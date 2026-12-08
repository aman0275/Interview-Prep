# Concurrency in practice: executors, CompletableFuture, back-pressure and virtual threads
<!-- day: 3 | short: Concurrency in practice -->

The previous module was about correctness. This one is about building concurrent services that behave under load: sizing thread pools, choosing rejection policies, composing async work with `CompletableFuture` without losing errors, keeping overload visible (back-pressure), shutting down gracefully, and what virtual threads change. Most of these topics map straight onto your ingestion pipeline.

## Executors and thread pools

### Why pools
Creating a platform thread costs about 1 MB of stack and a kernel thread. Pools reuse threads, **bound concurrency**, queue excess work and centralise error handling and naming.

### ThreadPoolExecutor: the parameters that matter
```java
ThreadPoolExecutor pool = new ThreadPoolExecutor(
    20,                                   // corePoolSize
    40,                                   // maximumPoolSize
    60, TimeUnit.SECONDS,                 // keep-alive for threads above core
    new ArrayBlockingQueue<>(500),        // bounded work queue
    new NamedThreadFactory("async-"),     // readable thread dumps
    new ThreadPoolExecutor.CallerRunsPolicy());  // what to do when full
```
**How it grows (a classic trick question):**
1. Fewer than `core` threads → start a new thread.
2. Otherwise → **queue** the task.
3. Queue full → start threads up to `max`.
4. Max reached and queue full → **reject** via the policy.

So with an unbounded queue, `max` is never used and the pool never grows beyond core.

### Rejection policies

| Policy | Behaviour | When |
|---|---|---|
| `AbortPolicy` (default) | Throws `RejectedExecutionException` | Caller can handle failure (return 503) |
| **`CallerRunsPolicy`** | The submitting thread runs the task itself | Natural back-pressure: slows the producer |
| `DiscardPolicy` | Silently drops | Almost never; data loss without trace |
| `DiscardOldestPolicy` | Drops the oldest queued task | Latest-value-wins work (telemetry) |

### Sizing
- **CPU-bound:** threads ≈ number of cores (+1).
- **I/O-bound:** threads ≈ cores × (1 + wait time / compute time). With 8 cores and tasks that wait 90% of the time, ~80 threads.
- But **downstream limits win**: a pool of 200 threads calling a database with 20 connections just makes 180 threads wait for connections. Size pools against the scarcest resource (DB connections, a provider's rate limit).
- Measure: queue depth, active threads, task wait time vs run time, rejections. Expose them as metrics (Micrometer's `ExecutorServiceMetrics`).

### Factory methods to avoid in servers
- `newFixedThreadPool`, `newSingleThreadExecutor`: unbounded queues (memory and hidden latency under overload).
- `newCachedThreadPool`: unbounded **threads** (thousands of threads under a spike).
- Build `ThreadPoolExecutor` explicitly, or Spring's `ThreadPoolTaskExecutor` with explicit sizes.

> **From your work** — Your service's async pool is exactly this shape: core 20, max 40, queue 500, `CallerRunsPolicy`, plus a dedicated audit-freeze executor and a single-thread `sftpExecutor`. Know why each choice was made: the bounded queue keeps memory predictable, `CallerRunsPolicy` pushes back on the producer instead of dropping work, and separate executors **isolate** workloads (bulkheads) so a burst of SFTP file jobs can't starve audit freezes. One honest caveat to raise yourself: `CallerRunsPolicy` on a request thread makes that HTTP request slow, which is back-pressure but can surprise callers.

## Futures and CompletableFuture

### Future
`Future.get()` blocks; there's no way to chain or combine. `CompletableFuture` (Java 8) fixes that.

### CompletableFuture essentials
```java
CompletableFuture<Factors> factorsF = supplyAsync(() -> effClient.batchFactors(keys), ioPool);
CompletableFuture<Plants>  plantsF  = supplyAsync(() -> plantRepo.load(companyId), ioPool);

CompletableFuture<Report> reportF = factorsF
    .thenCombine(plantsF, (factors, plants) -> calculator.compute(factors, plants))
    .orTimeout(5, TimeUnit.SECONDS)                       // Java 9+
    .exceptionally(ex -> Report.partial(ex));              // recover
```

| Method | Use |
|---|---|
| `supplyAsync(fn, executor)` / `runAsync` | Start async work: **always pass an executor** |
| `thenApply` | Transform the result (like `map`) |
| `thenCompose` | Chain another async call (like `flatMap`) |
| `thenCombine` | Combine two independent futures |
| `allOf(...)` / `anyOf(...)` | Wait for all or first; `allOf` returns `Void`, so `join` each future afterwards |
| `exceptionally` / `handle` / `whenComplete` | Recover, transform result-or-error, side effects |
| `orTimeout` / `completeOnTimeout` | Timeouts (Java 9+) |

### The pitfalls
1. **Default executor:** without an executor argument, async stages run on `ForkJoinPool.commonPool()`, shared JVM-wide and sized for CPU work (cores − 1). Blocking I/O there starves parallel streams and everything else. **Always pass a dedicated executor for I/O.**
2. **Swallowed exceptions:** an exception inside a stage completes the future exceptionally; if nobody calls `join`/`get` or attaches a handler, it vanishes. Always end chains with `handle`/`whenComplete` and logging, or join them.
3. **`join()` wraps errors** in `CompletionException`; unwrap `getCause()` when mapping to domain errors.
4. **Non-async variants** (`thenApply`) run on whichever thread completed the previous stage, which may be a scarce I/O thread; use `thenApplyAsync(fn, executor)` for heavy work.
5. **Cancellation doesn't interrupt** the underlying task; it only completes the future.
6. **Fan-out without limits:** `allOf` over 10,000 futures submits 10,000 tasks at once; bound it (batches, a semaphore, or a sized executor).

```java
// Fan out per category, bounded by the executor, then fail fast or collect errors
List<CompletableFuture<CategoryResult>> futures = categories.stream()
    .map(c -> supplyAsync(() -> processCategory(c), categoryPool)
              .handle((res, ex) -> ex == null ? res : CategoryResult.failed(c, ex)))  // isolate failures
    .collect(toList());
List<CategoryResult> results = futures.stream().map(CompletableFuture::join).collect(toList());
```

> **From your work** — In the Scope 3 consumer you process categories in parallel with `CompletableFuture`s and isolate faults per category, so one bad category doesn't fail the whole file. That's the `handle` pattern above. Expect a follow-up on which executor those futures run on and what bounds the fan-out.

## Back-pressure: keeping overload visible

**The principle:** when consumers can't keep up, slow down the producers, and keep the backlog somewhere durable and observable, not in JVM memory.

| Mechanism | Where |
|---|---|
| Bounded queue + `CallerRunsPolicy` | In-process executors |
| `Semaphore` around work | Limits in-flight tasks; blocks or rejects producers |
| Blocking the consumer loop | Stop polling Kafka or SQS while busy; backlog stays in the broker as lag or queue depth |
| HTTP 429/503 with `Retry-After` | Service boundaries |
| Reactive streams `request(n)` | Reactor, RxJava, Kafka Streams |

```flow
title: Back-pressure in a Kafka consumer
k: Kafka partition\n(backlog = lag) [queue]
l: Listener thread
s: Semaphore\n(N slots)
p: Worker pool [worker]
d: Database [db]
m: KEDA scales on lag [ext]
k -> l : poll only when a slot is free
l -> s : acquire
s -> p : process
p -> d
p --> s : release
k --> m
```

> **From your work** — This is your design decision, and the reasoning is the senior part: an unbounded async queue would have made consumer lag look like zero (everything instantly pulled into the JVM), so the autoscaler would never react and a crash would lose everything in memory. Blocking the listener on a semaphore keeps the backlog in Event Hubs, makes lag an honest scaling signal, and bounds memory. Kafka settings supported it: concurrency 1, `max-poll-records` 1 and `max.poll.interval` of 2 hours so long file jobs don't trigger rebalances.

## Graceful shutdown

When Kubernetes stops a pod it sends SIGTERM, waits `terminationGracePeriodSeconds`, then SIGKILL.
1. Stop taking new work: readiness fails, listeners pause, HTTP server stops accepting (`server.shutdown=graceful`).
2. Let in-flight work finish within a deadline: `executor.shutdown()` then `awaitTermination(timeout)`; `shutdownNow()` interrupts what's left.
3. Commit or release what's done; leave the rest for redelivery.
4. Make tasks **interruptible**: check `Thread.interrupted()` in long loops and don't swallow `InterruptedException` (restore the flag with `Thread.currentThread().interrupt()`).

> **From your work** — Your `SmartLifecycle` ScaleDownGuard does exactly this: pause the Kafka and SQS listeners, acquire all semaphore permits (meaning nothing is in flight), drain the executor for up to 7,200 s, with `server.shutdown=graceful` and a pod grace period of 7,320 s so Kubernetes (and Karpenter) won't force-kill a pod mid-file-job. Using `SmartLifecycle` phases controls the order: stop consumers before the beans they depend on.

## Parallel streams and ForkJoin
- `ForkJoinPool` uses **work stealing**: idle threads steal tasks from busy threads' deques. Great for divide-and-conquer CPU work (`RecursiveTask`).
- Parallel streams run on the common pool. Use only for large, CPU-bound, stateless operations on splittable sources (arrays, `ArrayList`), and measure. Never for I/O, never inside request handling on a busy server.

## Virtual threads (Java 21)

- A **virtual thread** is a lightweight thread scheduled by the JVM onto a small pool of **carrier** (platform) threads. When it blocks on I/O, it **unmounts** and the carrier runs another one. Millions can exist.
- So the simple **thread-per-request, blocking style** scales like async code, without callbacks or reactive operators.

```java
try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
    List<Future<Rate>> rates = currencies.stream()
        .map(c -> executor.submit(() -> fxClient.rate(c)))      // blocking call, cheap thread
        .toList();
    ...
}
```

**What doesn't change, and the gotchas:**
- Virtual threads make **waiting** cheap, not **CPU** cheaper. CPU-bound work gains nothing.
- **Downstream limits still apply.** 100,000 virtual threads calling a database with 20 connections all wait on the pool. Use **semaphores** to limit concurrency to scarce resources (don't pool virtual threads; create one per task).
- **Pinning:** in Java 21–23, blocking inside `synchronized` or native frames pins the carrier; use `ReentrantLock` around blocking calls (fixed in Java 24).
- **ThreadLocals** work but each of a million threads holding big ThreadLocal caches is expensive; scoped values are the future.
- Spring Boot 3.2+: `spring.threads.virtual.enabled=true` runs Tomcat requests, `@Async` and scheduled tasks on virtual threads.

| | Platform thread pool | Virtual threads | Reactive (WebFlux) |
|---|---|---|---|
| Programming model | Blocking, simple | Blocking, simple | Non-blocking operators |
| Concurrency limit | Pool size (hundreds) | Practically unbounded | Event loops |
| Debugging, stack traces | Good | Good | Harder |
| Back-pressure | Bounded queue | Explicit semaphores | Built into the protocol |
| Best for | CPU work, legacy | I/O-heavy services | Streaming, very high fan-out with back-pressure |

## Structured concurrency (preview in 21+)
`StructuredTaskScope` treats a group of subtasks as one unit: if one fails, the others are cancelled; the scope doesn't exit until all are done. It fixes the "orphaned future" and "forgotten error" problems of ad hoc `CompletableFuture` fan-out.

## Say it

> **30 seconds** — I build thread pools explicitly with bounded queues and a deliberate rejection policy, size them against the scarcest downstream resource, and separate workloads into their own executors as bulkheads. CompletableFuture chains always get a dedicated executor, a timeout and an error handler. Overload must stay visible: semaphores and blocked consumers keep the backlog in the broker as lag. Shutdown drains in-flight work before the process exits. Virtual threads make blocking I/O cheap, but I still bound access to databases and providers with semaphores.

> **2 minutes** — Our async pool was core 20, max 40, a bounded queue of 500 and CallerRunsPolicy, with separate executors for SFTP jobs and audit freezes so one workload couldn't starve another. Since a ThreadPoolExecutor queues before it grows, the bounded queue matters, and CallerRunsPolicy gives back-pressure instead of silent drops. In the Kafka consumer, I didn't hand messages to an unbounded queue; the listener blocks on a semaphore until a slot is free, so the backlog stays in the broker and KEDA can scale on honest lag. Categories in a file are processed in parallel with CompletableFutures on our own executor, each with handle so one failing category is recorded without failing the file. On shutdown, a SmartLifecycle bean pauses listeners, acquires every permit, and drains for up to two hours, matching the pod's termination grace period. If we moved to Java 21, I'd use virtual threads for the blocking HTTP and database calls, keep semaphores for DB and provider limits, and replace synchronized around blocking calls with ReentrantLock to avoid pinning.

## Scenarios

<details class="q"><summary>You set core = 10, max = 100 with an unbounded LinkedBlockingQueue. Under load, only 10 threads ever run. Why?</summary>

`ThreadPoolExecutor` only creates threads beyond core when the queue **rejects** an offer. An unbounded queue never rejects, so tasks queue forever and max is never reached. Use a bounded queue (then threads grow to max when it fills), or set core equal to the desired size.
</details>

<details class="q"><summary>Your service's parallel streams became slow after someone added CompletableFuture.supplyAsync calls for HTTP requests. Why?</summary>

Both use `ForkJoinPool.commonPool()` by default. The HTTP calls block common-pool threads, so CPU-bound parallel streams (and anything else on the common pool) wait for free workers. Give the I/O futures their own executor (or virtual threads), and keep the common pool for CPU work.
</details>

<details class="q"><summary>An async task fails but nothing is logged and the caller thinks it succeeded. How did that happen and how do you prevent it?</summary>

The exception completed the CompletableFuture exceptionally, but nothing joined it or attached a handler, so it was never observed (fire-and-forget). The same happens with `executor.submit()` if nobody calls `get()`; with `execute()` the uncaught exception handler logs it instead. Prevent it with `whenComplete`/`handle` that logs and records failure, an uncaught-exception handler on thread factories, metrics on task failures, and for important work, persistent status (the task records success or failure in the database, like a retrigger-able upload status).
</details>

<details class="q"><summary>With virtual threads, is a connection pool still needed? Is a thread pool?</summary>

A connection pool, yes: database connections are expensive and the database limits them; virtual threads just wait cheaply for a connection. A thread pool, no: virtual threads are cheap and should be created per task, not pooled. To limit concurrency to a resource (a provider allowing 50 parallel calls), use a semaphore rather than a fixed-size pool.
</details>

## Traps

- `Executors.newFixedThreadPool` and `newCachedThreadPool` in servers.
- `supplyAsync` without an executor for I/O.
- Fire-and-forget futures with no error handling.
- `allOf` over unbounded fan-out.
- Swallowing `InterruptedException`.
- Pooling virtual threads.
- Thinking virtual threads remove the need for connection limits.
