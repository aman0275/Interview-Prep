# Object-oriented design and low-level design (LLD) rounds in Java
<!-- day: 7 | short: OO design and LLD -->

Many companies run a **low-level design** or **machine coding** round: design the classes for a parking lot, a rate limiter, an LRU cache, a task scheduler or an elevator in 45–90 minutes, often with working code. The bar at senior level isn't "knows the GoF book". It's clean boundaries, the right abstractions (not too many), thread safety where it matters, extensibility you can justify, and tests.

## SOLID, with the trade-offs

| Principle | Meaning | Real use | Overuse looks like |
|---|---|---|---|
| **S**ingle responsibility | One reason to change | Split parsing, validation, calculation, persistence | 40 one-method classes |
| **O**pen/closed | Extend by adding code, not editing | New processor class per category, registered by type | Plug-in frameworks for things that never change |
| **L**iskov substitution | Subtypes honour the base contract | No `UnsupportedOperationException` in overrides | Inheritance for code reuse |
| **I**nterface segregation | Small, focused interfaces | `Reader`/`Writer` instead of one `Repository` god interface | Interfaces with one implementation "just in case" |
| **D**ependency inversion | Depend on abstractions; inject them | Services depend on a `FactorClient` interface; tests use fakes | Interfaces for every class |

**Composition over inheritance:** inheritance couples you to the parent's internals and fixes behaviour at compile time; composition (delegate to injected collaborators) lets you swap behaviour and test pieces alone. Use inheritance for true "is-a" with stable base classes (often abstract templates), composition otherwise.

## Design patterns you should actually use

| Pattern | Problem it solves | Java/Spring example |
|---|---|---|
| **Strategy** | Swap algorithms at runtime | Pricing rules, scoring methods, retry policies; `Comparator` |
| **Factory / registry** | Pick an implementation by type | `Map<DocumentType, Processor>` built from injected beans |
| **Builder** | Many optional parameters, readable construction | Lombok `@Builder`, `HttpRequest.newBuilder()` |
| **Template method** | Fixed algorithm skeleton, varying steps | Abstract base processor: `validate → transform → persist` with hooks |
| **Chain of responsibility** | Try handlers in order until one handles | Servlet filters, Spring Security chain, fallback resolvers |
| **Decorator** | Add behaviour around an object | `BufferedInputStream`, caching or metrics wrappers, Spring proxies |
| **Observer / pub-sub** | Notify many listeners of events | Spring `ApplicationEvent`, Kafka consumers |
| **Adapter** | Make an external API fit your interface | Wrapping a PSP or an LLM provider behind your own interface |
| **State** | Behaviour depends on state with explicit transitions | Order or payment state machines (enum with allowed transitions) |
| **Singleton** | One instance | Spring beans (prefer them over static singletons) |

> **From your work** — Your codebase is a pattern catalogue you can talk through honestly: factory, strategy and processor families (OCR processors per document type, Scope 3 category processors, the two-axis SBTi factory, scoring and report generators), chain of responsibility (translation resolvers), builder (`ActivityDataBuilder`), a state machine (`InputProcessingState`), and, in your Python matching service, an LLM client abstraction with OpenAI and Bedrock implementations behind one interface, switched by a configuration flag (adapter + strategy). The YAGNI story is just as valuable: a Kahn's-algorithm dependency scorer for questionnaires was built and then replaced within a day by config-driven rule processors once it was clear v1 didn't need question dependencies. Knowing when *not* to add a pattern is the senior part.

## How to run an LLD interview

1. **Clarify requirements and scope (5 min):** core use cases, what's out of scope, concurrency needs, scale (in-memory only?), extensibility expected.
2. **Identify entities and responsibilities (5–10 min):** nouns become classes, verbs become methods; find the core abstraction that will vary.
3. **Define interfaces and relationships:** sketch a class diagram; mark what's an interface (variation point) vs a concrete class.
4. **Write the core code (20–40 min):** start with the main flow end to end, then fill in. Use enums, records, immutable value objects, and clear names.
5. **Handle concurrency and edge cases:** what if two threads do X at once?
6. **Test and extend:** show a test or a main method; discuss how to add the next feature (a new vehicle type, a new rate-limit algorithm).

## Worked example 1: rate limiter (token bucket)

**Requirements:** limit each client to N requests per period with bursts allowed; thread-safe; pluggable algorithms.

```java
public interface RateLimiter {
    boolean tryAcquire(String clientId);
}

final class TokenBucket {
    private final long capacity;
    private final double refillPerNano;
    private double tokens;
    private long lastRefill;

    TokenBucket(long capacity, double refillPerSecond, long now) {
        this.capacity = capacity;
        this.refillPerNano = refillPerSecond / 1_000_000_000d;
        this.tokens = capacity;
        this.lastRefill = now;
    }

    synchronized boolean tryConsume(long now) {          // per-bucket lock: clients don't contend
        tokens = Math.min(capacity, tokens + (now - lastRefill) * refillPerNano);
        lastRefill = now;
        if (tokens >= 1) { tokens -= 1; return true; }
        return false;
    }
}

public final class TokenBucketRateLimiter implements RateLimiter {
    private final ConcurrentHashMap<String, TokenBucket> buckets = new ConcurrentHashMap<>();
    private final long capacity;
    private final double refillPerSecond;
    private final LongSupplier clock;                     // injectable for tests

    public TokenBucketRateLimiter(long capacity, double refillPerSecond, LongSupplier clock) {
        this.capacity = capacity; this.refillPerSecond = refillPerSecond; this.clock = clock;
    }

    @Override public boolean tryAcquire(String clientId) {
        long now = clock.getAsLong();
        return buckets.computeIfAbsent(clientId, id -> new TokenBucket(capacity, refillPerSecond, now))
                      .tryConsume(now);
    }
}
```
**Discussion points:** an injectable clock makes it testable; per-bucket locking avoids a global lock; idle buckets need eviction (Caffeine with `expireAfterAccess`); across many servers the state moves to Redis with an atomic Lua script (see [edge and traffic](#sd-06-edge-traffic)); other algorithms (sliding window) implement the same interface.

## Worked example 2: parking lot

**Requirements:** multiple floors; spot sizes (motorcycle, compact, large); vehicles park in the smallest fitting spot; tickets with entry time; fees by duration and vehicle type; concurrent entry gates.

```java
enum SpotSize { SMALL, MEDIUM, LARGE }
enum VehicleType {
    MOTORCYCLE(SpotSize.SMALL), CAR(SpotSize.MEDIUM), TRUCK(SpotSize.LARGE);
    final SpotSize minSize;
    VehicleType(SpotSize s) { this.minSize = s; }
}
record Vehicle(String plate, VehicleType type) {}
record Ticket(String id, Vehicle vehicle, Spot spot, Instant entry) {}

final class Spot {
    final String id; final SpotSize size;
    private final AtomicReference<Vehicle> occupant = new AtomicReference<>();
    Spot(String id, SpotSize size) { this.id = id; this.size = size; }
    boolean tryOccupy(Vehicle v) { return occupant.compareAndSet(null, v); }   // two gates can't take one spot
    void release() { occupant.set(null); }
    boolean fits(Vehicle v) { return size.compareTo(v.type().minSize) >= 0; }
}

interface FeePolicy { Money fee(Ticket t, Instant exit); }       // strategy: hourly, flat, weekend…
interface SpotAllocator { Optional<Spot> allocate(Vehicle v); }   // strategy: nearest, smallest-fit…

final class ParkingLot {
    private final SpotAllocator allocator;
    private final FeePolicy feePolicy;
    private final Map<String, Ticket> active = new ConcurrentHashMap<>();
    private final Clock clock;

    ParkingLot(SpotAllocator allocator, FeePolicy feePolicy, Clock clock) {
        this.allocator = allocator; this.feePolicy = feePolicy; this.clock = clock;
    }

    Ticket enter(Vehicle v) {
        Spot spot = allocator.allocate(v).orElseThrow(() -> new LotFullException(v.type()));
        Ticket t = new Ticket(UUID.randomUUID().toString(), v, spot, clock.instant());
        active.put(t.id(), t);
        return t;
    }

    Money exit(String ticketId) {
        Ticket t = Optional.ofNullable(active.remove(ticketId)).orElseThrow(UnknownTicketException::new);
        t.spot().release();
        return feePolicy.fee(t, clock.instant());
    }
}
```
**Discussion points:** spot allocation is the concurrency hot spot (CAS on the spot; the allocator retries the next candidate if `tryOccupy` fails); allocator and fee policy are strategies (the parts that vary); `Clock` is injected for tests; per-size free lists (`ConcurrentLinkedDeque<Spot>`) make allocation O(1); persistence and payments are out of scope unless asked.

## Worked example 3: bounded blocking queue (a concurrency classic)
```java
public final class BoundedBuffer<T> {
    private final Object[] items;
    private int head, tail, count;
    private final ReentrantLock lock = new ReentrantLock();
    private final Condition notFull = lock.newCondition();
    private final Condition notEmpty = lock.newCondition();

    public BoundedBuffer(int capacity) { items = new Object[capacity]; }

    public void put(T item) throws InterruptedException {
        lock.lock();
        try {
            while (count == items.length) notFull.await();     // while, not if: spurious wake-ups
            items[tail] = item; tail = (tail + 1) % items.length; count++;
            notEmpty.signal();
        } finally { lock.unlock(); }
    }

    @SuppressWarnings("unchecked")
    public T take() throws InterruptedException {
        lock.lock();
        try {
            while (count == 0) notEmpty.await();
            T item = (T) items[head]; items[head] = null; head = (head + 1) % items.length; count--;
            notFull.signal();
            return item;
        } finally { lock.unlock(); }
    }
}
```
Say why two conditions (producers and consumers wait on different things, so `signal` wakes the right kind), why `while`, and that in real code you'd use `ArrayBlockingQueue`.

## Other common LLD prompts and their core

| Prompt | The core abstraction | Concurrency or tricky part |
|---|---|---|
| LRU / LFU cache | Map + doubly linked list (LFU: frequency buckets) | Thread safety; O(1) operations |
| Task scheduler / cron | `PriorityQueue` by next run time, worker pool | Delayed execution, cancellation, recurring jobs |
| Elevator system | Request queues per direction, a dispatch strategy | Scheduling algorithm (SCAN/LOOK), state per car |
| Splitwise / expense sharing | Ledger of balances, settlement simplification | Precision (minor units), graph minimisation |
| Logger / log library | Appenders (strategy), levels, formatter (decorator) | Async appender with bounded queue |
| Vending machine / ATM | State pattern | Invalid transitions, concurrency on inventory |
| Pub-sub / event bus | Topics, subscribers, delivery | Ordering, slow subscribers, back-pressure |
| Snake and ladder, chess | Board, pieces, rules (strategy per piece) | Move validation, extensibility |
| Library or hotel booking | Inventory, reservations | Double booking (same as [ticket booking](#sd-23-ticket-booking), in memory) |

## Say it

> **30 seconds** — In LLD rounds I clarify scope, find the abstraction that varies, and model it as an interface with strategy or factory implementations, keeping value objects immutable and using enums for closed sets. I handle concurrency where it actually matters (CAS on a parking spot, per-key locks for rate limit buckets), inject clocks for testability, and stop at the abstractions the requirements justify.

> **2 minutes** — I start by pinning down use cases and what's out of scope, then list entities and their responsibilities, and look for the variation points the interviewer is likely to extend, such as fee rules or allocation strategies, because those deserve interfaces; everything else stays concrete. I write the main flow end to end first so there's always working code, using records for values, enums for closed categories, and constructor injection so the design is testable. Then I look for races: two gates taking the same spot is a compare-and-set on the spot, and rate limiting uses a ConcurrentHashMap of buckets with per-bucket locking. I mention how it would grow, like moving rate-limit state to Redis with a Lua script, without building it. In my own work I've used processor registries, chains of resolvers and state machines, and I've also removed a premature abstraction, a dependency-graph scorer, within a day once requirements showed it wasn't needed.

## Scenarios

<details class="q"><summary>The interviewer asks you to add a new vehicle type (electric car needing a charging spot) to your parking lot. What changes?</summary>

Add `ELECTRIC` to the vehicle type and a spot capability (charging) rather than a new size; the allocator's fit check becomes `size fits && capabilities ⊇ required`. Fee policy may add a charging fee via a decorator around the existing policy. If the design isolated allocation and fees behind strategies, the change touches those two plus an enum, not the `ParkingLot` flow, which is the point of open/closed.
</details>

<details class="q"><summary>Inheritance or composition for "different kinds of report generators that share 80% of their steps"?</summary>

A template method (abstract base with the fixed sequence and abstract hook steps) is reasonable when the skeleton is genuinely stable. If steps vary independently (different data loaders × different renderers), compose: a generator built from a `Loader` and a `Renderer` strategy, avoiding a subclass explosion. Many teams start with the template and refactor to composition when variations multiply.
</details>

<details class="q"><summary>How do you make time-dependent code (fees, token refill, expiry) testable?</summary>

Inject time: a `java.time.Clock` (or a `LongSupplier` for nanos) passed in the constructor. Production uses `Clock.systemUTC()`; tests use `Clock.fixed(...)` or a mutable fake clock they advance. Never call `Instant.now()` or `System.currentTimeMillis()` deep inside logic.
</details>

## Traps

- Drawing 20 classes before any code.
- Inheritance hierarchies for everything.
- Static singletons and global state.
- Ignoring concurrency when the prompt implies multiple users.
- `Instant.now()` everywhere.
- Patterns without a reason you can name.
- Over-engineering beyond the stated requirements.
