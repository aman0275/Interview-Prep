# Java mock round: rapid-fire questions, deep-dive prompts and a coding drill
<!-- day: 8 | short: Java mock round -->

Day 8 is a timed mock. Do it in three parts: **20 minutes of rapid-fire** (answer each question out loud in under a minute, then open the answer), **25 minutes of deep-dive prompts** (talk for 3–5 minutes each, using your own production examples), and a **45-minute coding drill**. Mark anything you hesitated on and reread that module.

## Part 1: rapid-fire (aim for crisp, 30–60 second answers)

### Language and collections

<details class="q"><summary>What's the difference between `==` and `equals()`?</summary>

`==` compares references for objects (identity) and values for primitives; `equals()` compares logical equality as defined by the class. Strings, boxed numbers and enums: use `equals` (enums are singletons, so `==` also works and is null-safe). Watch the `Integer` cache: `Integer.valueOf(127) == Integer.valueOf(127)` is true but 128 is false.
</details>

<details class="q"><summary>Why is String immutable, and why does it matter?</summary>

Security (strings are used for class names, file paths, URLs; they can't be changed after validation), thread safety without locks, safe use as hash keys with a cached hash code, and string-pool interning. The cost is garbage when concatenating in loops, solved with `StringBuilder`.
</details>

<details class="q"><summary>`final`, `finally`, `finalize`?</summary>

`final`: a variable can't be reassigned, a method can't be overridden, a class can't be extended. `finally`: a block that always runs after try/catch (except on JVM exit). `finalize`: deprecated object cleanup hook, unpredictable and slow; use try-with-resources or `Cleaner`.
</details>

<details class="q"><summary>Abstract class vs interface in modern Java?</summary>

Interfaces define capabilities, support multiple inheritance of type, and since Java 8 can have default and static methods (private methods since 9), but no instance state. Abstract classes can have state, constructors and protected members, and a class can extend only one. Default to interfaces; use an abstract class for a shared skeleton with state (template method).
</details>

<details class="q"><summary>How does HashMap handle collisions, and what's treeification?</summary>

Entries in the same bucket form a linked list; since Java 8, a bucket with 8+ entries (when the table has at least 64 buckets) becomes a red-black tree, so worst-case lookups are O(log n). It converts back below 6 entries. The table doubles when size exceeds capacity × 0.75.
</details>

<details class="q"><summary>`ArrayList` vs `LinkedList`?</summary>

ArrayList: O(1) random access, amortised O(1) append, compact and cache-friendly. LinkedList: O(1) insert/remove at known nodes, but O(n) access and poor locality with per-node overhead. ArrayList (or ArrayDeque for queues) wins in practice almost always.
</details>

<details class="q"><summary>What's a fail-fast iterator?</summary>

It throws `ConcurrentModificationException` if the collection is structurally modified during iteration other than through the iterator, detected through a modification counter. It's best-effort bug detection, not a concurrency guarantee. Concurrent collections have weakly consistent iterators instead.
</details>

<details class="q"><summary>What does PECS mean?</summary>

Producer Extends, Consumer Super: use `? extends T` when you only read Ts from a structure, `? super T` when you only write Ts into it. Example: `Collections.copy(List<? super T> dest, List<? extends T> src)`.
</details>

<details class="q"><summary>What's type erasure and one consequence of it?</summary>

Generic type arguments are removed at compile time; at runtime `List<String>` is just `List`. Consequences: no `new T()`, no `instanceof List<String>`, no overloads that differ only in type arguments, and generic arrays are awkward.
</details>

<details class="q"><summary>Records: what do you get, and what can't they do?</summary>

A final class with private final fields, a canonical constructor (with optional compact validation), accessors, and equals/hashCode/toString. They can implement interfaces and have static members and methods. They can't extend classes, have extra instance fields, or be mutable, so they're unsuitable as JPA entities.
</details>

### JVM and concurrency

<details class="q"><summary>What are the main memory areas of the JVM?</summary>

Heap (young: Eden + survivors; old), metaspace (class metadata, native memory), thread stacks, code cache, and direct (off-heap) buffers. A container's memory limit must cover all of them, not just the heap.
</details>

<details class="q"><summary>G1 vs ZGC: when would you choose each?</summary>

G1 is the default balanced collector with a pause-time goal (~200 ms), good for most services. ZGC does compaction concurrently with sub-millisecond pauses regardless of heap size, at some throughput and memory cost; choose it for latency-sensitive services or very large heaps. Parallel GC for batch throughput.
</details>

<details class="q"><summary>What does `volatile` guarantee?</summary>

Visibility (a write is seen by subsequent reads in other threads) and ordering (no reordering across it; it establishes happens-before). Not atomicity: `count++` on a volatile is still a race.
</details>

<details class="q"><summary>`synchronized` vs `ReentrantLock`?</summary>

Both give mutual exclusion, reentrancy and visibility. `ReentrantLock` adds tryLock with timeout, interruptible acquisition, fairness and multiple conditions, but needs explicit unlock in finally. `synchronized` is simpler and well optimised. With virtual threads on Java 21–23, prefer ReentrantLock around blocking calls to avoid pinning.
</details>

<details class="q"><summary>How does a ThreadPoolExecutor decide to create threads vs queue vs reject?</summary>

Below core size: new thread. At core: queue the task. Queue full: grow up to max. Max reached and queue full: apply the rejection policy. So an unbounded queue means max is never used.
</details>

<details class="q"><summary>What is `CallerRunsPolicy` and why use it?</summary>

When the pool and queue are full, the submitting thread runs the task itself. That slows the producer naturally, a simple form of back-pressure, without dropping work or throwing. The trade-off: the caller (maybe a request thread) becomes slow.
</details>

<details class="q"><summary>What's the danger of `CompletableFuture.supplyAsync(task)` without an executor?</summary>

It runs on the shared `ForkJoinPool.commonPool()`, sized for CPU work. Blocking I/O there starves parallel streams and other async work in the JVM. Pass a dedicated executor for I/O.
</details>

<details class="q"><summary>Name four conditions for deadlock and one prevention technique.</summary>

Mutual exclusion, hold and wait, no pre-emption, circular wait. Prevent circular wait with a global lock ordering (e.g. always lock the lower ID first), or use tryLock with timeouts.
</details>

<details class="q"><summary>What are virtual threads good for, and not good for?</summary>

Good for high-concurrency blocking I/O (HTTP calls, DB queries) with simple thread-per-task code. Not good for CPU-bound work (no speed-up), and they don't remove downstream limits: still bound DB and provider concurrency with pools and semaphores. Don't pool them; watch for pinning in `synchronized` blocks on 21–23.
</details>

<details class="q"><summary>Why must ThreadLocals be cleared in thread pools?</summary>

Pooled threads are reused across tasks, so a value set for one request leaks into the next (wrong user or tenant context) and memory is never released. Clear in a finally block.
</details>

### Spring and data

<details class="q"><summary>How does `@Transactional` work under the hood?</summary>

A post-processor wraps the bean in a proxy. The proxy asks the transaction manager to begin (binding a connection to the thread with autocommit off), invokes the real method, then commits or rolls back based on the outcome. Calls that don't go through the proxy (self-invocation) get no transaction behaviour.
</details>

<details class="q"><summary>Which exceptions roll back a Spring transaction by default?</summary>

Unchecked exceptions (`RuntimeException`) and `Error`. Checked exceptions commit unless configured with `rollbackFor`.
</details>

<details class="q"><summary>`REQUIRED` vs `REQUIRES_NEW`?</summary>

REQUIRED joins an existing transaction or starts one. REQUIRES_NEW suspends the current transaction and runs in a new, independent one on a separate connection, committing or rolling back on its own. Use REQUIRES_NEW for audit records that must persist even if the caller fails, and watch connection usage.
</details>

<details class="q"><summary>When does `@TransactionalEventListener(AFTER_COMMIT)` fire, and what's its weakness?</summary>

After the publishing transaction commits successfully; not at all on rollback. Weakness: the event lives in memory, so a crash between commit and listener loses it. Use an outbox for must-deliver side effects.
</details>

<details class="q"><summary>What's the N+1 problem and three ways to fix it?</summary>

Loading N parents with one query, then lazily loading an association per parent (N more queries). Fixes: `JOIN FETCH` or `@EntityGraph`, batch fetching (`@BatchSize`), a second query with `IN (:ids)`, or DTO projections that fetch exactly what's needed.
</details>

<details class="q"><summary>Why doesn't Hibernate batch inserts with IDENTITY IDs?</summary>

It needs each generated ID immediately after insert to manage the entity, so it executes inserts one by one. Use a sequence with a pooled optimiser so IDs are assigned in memory and inserts can be batched.
</details>

<details class="q"><summary>Optimistic vs pessimistic locking?</summary>

Optimistic: a `@Version` column checked in the UPDATE; conflicts fail and are retried or reported; best for low contention and user edits. Pessimistic: `SELECT … FOR UPDATE` holds row locks until commit; best for high contention with short transactions; risks blocking and deadlocks.
</details>

<details class="q"><summary>How do you size a HikariCP pool?</summary>

Against the database, not the thread count: the database's useful concurrency (roughly cores × 2 plus disks) is shared by all pods, so per-pod size × max pods must fit `max_connections` with headroom. Keep it fixed-size, set a short connection timeout, and keep transactions short. More connections often make things slower.
</details>

<details class="q"><summary>What is Open Session in View and why disable it?</summary>

It keeps the Hibernate session open through the web layer, so lazy loading works during serialisation. It hides N+1 queries outside service transactions and holds connections longer. Disable it and fetch what each endpoint needs in the service.
</details>

<details class="q"><summary>Liveness vs readiness probes in Spring Boot?</summary>

Liveness: is the process healthy, or should Kubernetes restart it? Readiness: should it receive traffic right now? Don't check external dependencies in liveness, or a database blip restarts every pod.
</details>

## Part 2: deep-dive prompts (3–5 minutes each, use your own examples)

1. **"Tell me about a performance problem you solved in a Java service."** Pick one: initiative save 220 → 13 statements (IDENTITY vs pooled sequences and batching), N+1 2,147 → 156 ms, or JDBC batching 285.9 s → 1.6 s. Structure: symptom, measurement, mechanism, fix, proof, prevention.
2. **"How did you handle concurrency in your ingestion pipeline?"** Semaphore back-pressure in the Kafka listener, ack-after-slot semantics and why, per-category CompletableFutures with fault isolation, the bounded async pool with CallerRunsPolicy, separate executors as bulkheads, and the SmartLifecycle drain.
3. **"Explain a time a transaction or event ordering bug bit you, or could have."** The AFTER_COMMIT ranking refresh, why a plain listener would read stale data, the in-JVM lock's limits across pods, and the outbox or reconciliation fix for durability.
4. **"How would you migrate this service from Java 11 / Boot 2.7 to Java 21 / Boot 3?"** Dependency upgrades, javax → jakarta with OpenRewrite, Hibernate 6 query changes, Security 6 config, testing strategy, canary rollout, then adopting records, pattern matching and virtual threads.
5. **"Your service has almost no automated tests. What do you do?"** Testcontainers integration tests for the riskiest flows, regression tests for real incidents (silent data loss), unit tests for processor families, query-count assertions, CI gates on new code.
6. **"Walk me through what happens when a request hits your Spring Boot service."** Load balancer → Tomcat thread → filter chain (security, logging/MDC) → DispatcherServlet → handler mapping → argument resolution and validation → controller → service (transaction proxy) → repository (Hikari connection) → response serialisation → exception handling via ControllerAdvice → metrics and traces recorded.

## Part 3: coding drill (pick two, 20 minutes each)

1. **Thread-safe LRU cache** with `get`/`put` in O(1) (LinkedHashMap with access order plus a lock, or your own map + doubly linked list). Then discuss how Caffeine does better.
2. **Token-bucket rate limiter** per client (see the [OO design module](#java-10-design-lld)), with an injectable clock and a unit test that advances time.
3. **Bounded blocking queue** with `ReentrantLock` and two `Condition`s.
4. **Parallel fetch with timeout:** given a list of IDs, call a slow service for each with at most 10 in flight, a 2-second overall timeout, and partial results for failures (CompletableFuture + Semaphore, or virtual threads + Semaphore).
5. **Stream exercise:** from a list of activity records, compute total emissions per category per month, top 3 categories by total, and flag months with zero data, using collectors (`groupingBy`, `summingDouble`, `TreeMap` for ordering).

```java
// Drill 4 skeleton: bounded parallel calls with a deadline
ExecutorService ioPool = Executors.newFixedThreadPool(10, namedFactory("fetch-"));   // fixed size bounds concurrency
List<CompletableFuture<Result>> futures = ids.stream()
    .map(id -> CompletableFuture.supplyAsync(() -> client.fetch(id), ioPool)
        .completeOnTimeout(Result.timedOut(id), 2, TimeUnit.SECONDS)
        .exceptionally(ex -> Result.failed(id, ex)))
    .toList();
List<Result> results = futures.stream().map(CompletableFuture::join).toList();
// Note: completeOnTimeout doesn't cancel the underlying call; give the HTTP client its own timeout too.
```

## Self-score

| Area | Ready when you can… |
|---|---|
| Language | Explain equals/hashCode, generics variance and records vs classes without notes |
| Collections | Draw HashMap and ConcurrentHashMap internals and pick collections by access pattern |
| JVM | Size a JVM in a container and explain a GC log and a heap dump investigation |
| Concurrency | Explain happens-before, pool sizing, CompletableFuture pitfalls and back-pressure with your own example |
| Spring | Explain proxies, transaction propagation and rollback rules, and AFTER_COMMIT vs outbox |
| Data | Explain N+1, batching with sequences, pool sizing and locking choices with your numbers |
| Production | Describe timeouts, retries, circuit breakers, probes and a test strategy |
| LLD | Code a rate limiter or LRU cache cleanly in 20 minutes |

## Say it

> **Your Java elevator pitch (60 seconds)** — "I've spent the last few years building a Java 11 and Spring Boot 2.7 platform of about 169K lines: event-driven ingestion with Kafka and SQS, a calculation engine, and the APIs on top. The work I'm proudest of is the runtime behaviour: semaphore back-pressure that keeps backlog visible as consumer lag, bounded executors with CallerRunsPolicy, graceful drain on shutdown, and data access fixes like batching and set-based SQL that took jobs from minutes to seconds. I'm comfortable going deep on the JVM, concurrency and Spring internals, and I'm keen to bring that to a team on Java 21."

## Traps

- Answering rapid-fire questions with textbook definitions and no example.
- Claiming deep JVM tuning experience you can't back with a story (say what you'd measure instead).
- Hiding the thin test coverage instead of presenting the plan.
- Writing LLD code with no tests or clock injection.
