# Java concurrency foundations: threads, the memory model, locks and atomics
<!-- day: 3 | short: Concurrency foundations -->

Concurrency is where senior Java interviews spend the most time, because it's where production bugs hide. This module covers the theory you need to reason about correctness: what threads share, why code that "obviously works" fails under load, the Java Memory Model, and the tools for safe sharing. The next module turns this into practice: executors, `CompletableFuture`, back-pressure and virtual threads. The core track's [backend module](#23-backend) has a shorter overview.

## Threads and what they share

- A **thread** has its own stack (local variables, call frames) and program counter; all threads in the JVM share the **heap** (objects, static fields).
- So: local variables are safe; **shared mutable state** on the heap is the danger.
- Three ways to be thread-safe:
  1. **Don't share** (thread confinement: locals, `ThreadLocal`, one thread owns the data).
  2. **Don't mutate** (immutable objects, safely published).
  3. **Synchronise** access (locks, atomics, concurrent collections).

### Thread states
`NEW → RUNNABLE → (BLOCKED | WAITING | TIMED_WAITING) → TERMINATED`.
- `BLOCKED`: waiting to enter a `synchronized` block held by another thread.
- `WAITING` / `TIMED_WAITING`: `wait()`, `join()`, `LockSupport.park()`, `sleep(ms)`, waiting on a `ReentrantLock` or a queue.
- In a thread dump, many threads `BLOCKED` on the same monitor = lock contention; many `WAITING` on a pool's `getConnection` = pool exhaustion.

### Creating threads
`new Thread(runnable).start()` in production code is a smell: no reuse, no bound, no naming, no error handling. Use executors (next module). Always **name** threads (thread factories) so dumps are readable.

## The three hazards

### 1. Race conditions (atomicity)
`count++` is read–modify–write, three steps. Two threads can both read 5 and both write 6.

```java
class Counter {
    private int count;
    void increment() { count++; }            // not atomic: lost updates
}
```
**Check-then-act** is the same bug at a higher level: `if (!map.containsKey(k)) map.put(k, v)`, lazy initialisation, "if balance ≥ amount then debit".

### 2. Visibility
Without synchronisation, one thread's write may **never** be seen by another: the value can sit in a CPU cache or register, or the JIT may hoist a read out of a loop.

```java
private boolean running = true;              // missing volatile
void stop() { running = false; }
void loop() { while (running) { work(); } }  // may spin forever: the JIT can read 'running' once
```

### 3. Ordering
Compilers and CPUs reorder instructions when it doesn't change single-threaded behaviour. Another thread can observe a half-constructed object: the classic broken **double-checked locking** without `volatile`.

## The Java Memory Model: happens-before

The JMM guarantees that if action A **happens-before** action B, B sees A's effects. The rules that matter:
- **Program order** within one thread.
- **Monitor lock:** an unlock happens-before every subsequent lock of the same monitor.
- **volatile:** a write to a volatile field happens-before every subsequent read of that field.
- **Thread start/join:** `thread.start()` happens-before anything in that thread; everything in a thread happens-before another thread's successful `join()` on it.
- **Transitivity:** if A hb B and B hb C, then A hb C. This is how a volatile flag "publishes" all the writes made before it.
- **final fields:** correctly constructed objects' `final` fields are visible to all threads without synchronisation (if `this` doesn't escape the constructor).
- Concurrent utilities document their own guarantees (putting into a `ConcurrentHashMap` or `BlockingQueue` happens-before the retrieval).

### volatile
- Guarantees **visibility and ordering**, not atomicity. `volatile int count; count++` is still a race.
- Use it for flags, and for publishing an immutable object by swapping a reference:

```java
private volatile Map<String, Factor> factors = Map.of();   // readers never lock
void reload(Map<String, Factor> fresh) { factors = Map.copyOf(fresh); }  // atomic swap
```

### Safe publication
An object is safely published if the reference is stored in a `volatile` field, an `AtomicReference`, a `final` field of a properly constructed object, a field guarded by a lock, or a concurrent collection, or initialised by a static initialiser.

## Locks

### synchronized (intrinsic locks)
```java
synchronized void transfer(Account to, long amt) { ... }    // locks 'this'
synchronized (lockObject) { ... }                          // explicit monitor
```
- **Reentrant:** the same thread can re-acquire a lock it holds.
- Gives both mutual exclusion and visibility (unlock happens-before the next lock).
- The JVM optimises uncontended locking heavily; `synchronized` is not "slow" in modern Java.
- Lock on a **private final** object, not `this` or a `String` literal or a boxed `Integer` (others may lock it too).
- `wait()`/`notify()` must be called while holding the monitor, inside a `while (!condition)` loop (spurious wake-ups). Prefer higher-level utilities.
- **Virtual threads caveat (Java 21–23):** blocking inside `synchronized` pins the virtual thread to its carrier thread; prefer `ReentrantLock` around blocking I/O. Fixed in Java 24.

### java.util.concurrent.locks

| Lock | Adds over synchronized | Use when |
|---|---|---|
| `ReentrantLock` | `tryLock()` with timeout, interruptible locking, fairness option, multiple `Condition`s | You need timeouts, try-lock, or per-key lock registries |
| `ReentrantReadWriteLock` | Many readers or one writer | Read-heavy data with occasional writes (beware writer starvation) |
| `StampedLock` | Optimistic reads without locking, validated afterwards | Very read-heavy, short critical sections; not reentrant |

```java
lock.lock();
try { /* critical section */ }
finally { lock.unlock(); }      // always in finally
```

> **From your work** — Your scorecard ranking takes a `ReentrantLock` per `company:period` so two near-simultaneous answers can't interleave the delete-and-insert of the ranking snapshot. Interviewers will push on it: it only works within one JVM. Your answer: across pods use a Postgres advisory lock (`pg_advisory_xact_lock(hash)`) or `SELECT … FOR UPDATE` on a row per company and period, or route updates through a queue partitioned by that key. You already use a cross-pod advisory lock elsewhere (the entity-resolution rebuild, so only one pod rebuilds at a time).

## Deadlock, livelock and starvation

**Deadlock** needs all four: mutual exclusion, hold and wait, no pre-emption, circular wait. The classic one: thread 1 locks A then B; thread 2 locks B then A.

Prevention:
- **Global lock ordering** (always lock the lower account ID first).
- `tryLock(timeout)` and back off.
- Hold locks briefly; never call external code (I/O, callbacks, other services) while holding a lock.
- Detect: thread dumps show "Found one Java-level deadlock"; `ThreadMXBean.findDeadlockedThreads()`.

**Livelock:** threads keep reacting to each other and make no progress (both back off and retry in lockstep); fix with randomised backoff. **Starvation:** a thread never gets the lock (unfair locks, writer starvation with read–write locks).

**Database deadlocks** follow the same rules: two transactions updating the same rows in different orders. Order updates consistently (e.g. by primary key) and retry on deadlock errors.

## Atomics and CAS

- `AtomicInteger`, `AtomicLong`, `AtomicReference`, `AtomicBoolean` use **compare-and-swap** (a CPU instruction): "set to new value only if it's still the expected value", retried in a loop. Lock-free, no blocking.

```java
AtomicReference<State> state = new AtomicReference<>(State.IDLE);
if (state.compareAndSet(State.IDLE, State.RUNNING)) { start(); }   // only one thread wins
```
- `updateAndGet`/`accumulateAndGet` for functional updates (the function may run several times; keep it pure).
- **ABA problem:** a value changes A → B → A and CAS can't tell; `AtomicStampedReference` adds a version.
- **`LongAdder`** for hot counters: spreads increments over cells and sums on read; far less contention than `AtomicLong` (used by metrics libraries).
- Under heavy contention CAS loops spin and waste CPU; a lock may then be better.

## Synchronisers

| Tool | What it does | Example |
|---|---|---|
| `Semaphore(n)` | n permits; `acquire` blocks when none left | Limit concurrent calls to a provider; bound in-flight work |
| `CountDownLatch(n)` | Threads wait until count reaches zero (one-shot) | Wait for N parallel tasks or for startup |
| `CyclicBarrier(n)` | n threads wait for each other, reusable | Phased parallel algorithms |
| `Phaser` | Flexible, dynamic barrier | Multi-phase work with changing parties |
| `Exchanger` | Two threads swap objects | Rare |

> **From your work** — Semaphores are your strongest concurrency story. In the Kafka listener, a semaphore blocks polling while all processing slots are busy and a message is acked only once it holds a slot, so the backlog stays in the broker as consumer lag (which KEDA scales on) instead of hiding in an unbounded in-memory queue. You also used semaphores for SFTP file jobs and a generic per-queue SQS limiter (10 permits for LCA sensitivity), and your `SmartLifecycle` ScaleDownGuard drains in-flight work by acquiring **all** permits before shutdown. That's a textbook use of a semaphore as both a limiter and a drain barrier.

## ThreadLocal
- Per-thread variable: each thread sees its own value. Used for request context (MDC logging, security context, transactions in Spring).
- **In thread pools, always `remove()` in a `finally`**, or values leak into the next task on the same thread (wrong user context!) and memory leaks.
- Values don't flow into child tasks submitted to executors; propagate context explicitly (decorators like Spring's `TaskDecorator`). Java 21+ offers **scoped values** (preview) as a safer alternative for virtual threads.

## Say it

> **30 seconds** — Threads share the heap, so shared mutable state needs synchronisation for atomicity, visibility and ordering. The Java Memory Model defines happens-before through locks, volatile, thread start and join, and final fields. I prefer confinement and immutability first, then concurrent collections and atomics, then locks held briefly with a global order to prevent deadlock. volatile gives visibility, not atomicity. Semaphores bound concurrency, latches coordinate completion, and ThreadLocals must be cleared in pools.

> **2 minutes** — When I review concurrent code I ask three questions: is any read-modify-write or check-then-act not atomic, will other threads actually see this write, and can these operations be reordered in a way that breaks an invariant? The JMM answers the second and third with happens-before: unlocking a monitor, writing a volatile, starting or joining a thread, or putting into a concurrent collection publishes all earlier writes. My default tools: immutable snapshots swapped through a volatile reference for read-mostly data, ConcurrentHashMap's atomic methods for per-key state, atomics or LongAdder for counters, ReentrantLock when I need try-lock, timeouts or per-key locks, always unlocked in finally. Deadlocks come from inconsistent lock order or holding locks across I/O, so I order locks and keep critical sections tiny. In our ingestion service I used a semaphore to bound in-flight messages so the backlog stayed visible as Kafka lag, and to drain work on shutdown by acquiring every permit. And in-JVM locks only work in one process, so across pods I switch to advisory locks or row locks.

## Scenarios

<details class="q"><summary>Is `volatile` enough to make a counter thread-safe?</summary>

No. `volatile` makes each read and write visible and ordered, but `count++` is a read, an add and a write; two threads can interleave them and lose an update. Use `AtomicInteger.incrementAndGet()`, `LongAdder` for hot counters, or a lock. volatile is enough only when writes don't depend on the current value (a flag, or a reference swap).
</details>

<details class="q"><summary>Explain double-checked locking and why it needs `volatile`.</summary>

```java
private static volatile Config instance;
static Config get() {
    Config c = instance;
    if (c == null) {
        synchronized (Config.class) {
            c = instance;
            if (c == null) instance = c = new Config();
        }
    }
    return c;
}
```
Without volatile, the write of the reference can be reordered before the constructor's field writes, so another thread can see a non-null but half-initialised object on the unsynchronised first check. volatile forbids that reordering. Simpler alternatives: the holder-class idiom (lazy, thread-safe by class initialisation) or an enum singleton; in Spring, just make it a singleton bean.
</details>

<details class="q"><summary>Two threads transfer money between the same two accounts in opposite directions and the app hangs. Diagnose and fix.</summary>

A deadlock: thread 1 holds A's lock and waits for B; thread 2 holds B and waits for A. A thread dump confirms it ("Found one Java-level deadlock"). Fix with a global lock order (always lock the account with the smaller ID first), or `tryLock` with timeout and retry. In a database-backed system, do it in one transaction with rows updated in a consistent order, or with a single conditional update per account.
</details>

<details class="q"><summary>A user occasionally sees another user's data in a response. The code uses a ThreadLocal for the current tenant. What's wrong?</summary>

Server threads are pooled. If the ThreadLocal is set at the start of a request and not removed at the end (including on exceptions), the next request on that thread can read the stale tenant before it's set, or code that runs on a different path never sets it. Fix: set and clear in a filter with `try/finally { tenant.remove(); }`, and propagate context explicitly to async tasks (a `TaskDecorator`) instead of relying on the thread.
</details>

## Traps

- `volatile` for compound updates.
- Locking on `this`, strings or boxed values.
- Calling remote services while holding a lock.
- `wait()` outside a loop.
- In-JVM locks as if they were distributed locks.
- Forgetting `unlock()` in `finally`.
- Never clearing ThreadLocals.
