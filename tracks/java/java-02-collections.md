# Java collections: internals, complexity and choosing the right one
<!-- day: 1 | short: Collections -->

"How does HashMap work?" is the most asked Java question there is, and at senior level the follow-ups go deeper: treeification, resize cost, why `ConcurrentHashMap` doesn't lock the whole map, and how to build an LRU cache in five lines. Know the internals well enough to reason about performance, then know which collection to pick.

## The map of the collections framework

| Interface | Main implementations | Ordered? | Notes |
|---|---|---|---|
| `List` | `ArrayList`, `LinkedList`, `CopyOnWriteArrayList` | Insertion order, index access | `ArrayList` is the default |
| `Set` | `HashSet`, `LinkedHashSet`, `TreeSet`, `EnumSet` | Hash: none; Linked: insertion; Tree: sorted | `HashSet` is a `HashMap` with dummy values |
| `Map` | `HashMap`, `LinkedHashMap`, `TreeMap`, `ConcurrentHashMap`, `EnumMap` | As above | Not a `Collection` |
| `Queue` / `Deque` | `ArrayDeque`, `PriorityQueue`, `LinkedList`, `ArrayBlockingQueue`, `LinkedBlockingQueue` | FIFO, priority, or both ends | `ArrayDeque` beats `Stack` and `LinkedList` |

## HashMap internals

### Structure
- An array of **buckets** (`Node<K,V>[] table`), default capacity 16, always a power of two.
- `put(k, v)`: compute `hash = h ^ (h >>> 16)` (spreads high bits into low bits), bucket index `= hash & (n - 1)`.
- Collisions chain in a **linked list** in the bucket. Java 8+: when a bucket has **8 or more** entries (and the table has at least 64 buckets), it converts to a **red-black tree**, so worst-case lookup is O(log n) instead of O(n). It converts back below 6.
- **Load factor** 0.75: when size exceeds capacity × 0.75, the table **doubles** and every entry is redistributed (each entry either stays at index `i` or moves to `i + oldCapacity`, a cheap bit check).

```flow
title: HashMap.put(key, value)
k: key.hashCode() [client]
h: spread: h ^ (h >>> 16)
i: index = hash & (n - 1)
b: Bucket empty?
n: Store new node
c: Walk chain or tree;\nequals() match?
r: Replace value
a: Append; treeify at 8
s: size > 0.75 × n?\nresize ×2 [worker]
k -> h
h -> i
i -> b
b -> n : yes
b -> c : no
c -> r : match
c -> a : no match
n -> s
a -> s
```

### What follows from this
- Average O(1) `get`/`put`, assuming a decent `hashCode`. A terrible `hashCode` (constant) degrades to a tree per bucket (O(log n)), or a list for non-comparable keys.
- **Pre-size** when you know the count: `new HashMap<>(expected * 4 / 3 + 1)` (or Java 19's `HashMap.newHashMap(n)`), to avoid repeated resizes when loading large data.
- Iteration order is undefined and can change after a resize: never depend on it. Use `LinkedHashMap` for insertion order, `TreeMap` for sorted.
- `HashMap` allows one null key and null values; `ConcurrentHashMap` and `Map.of` allow neither.
- **Not thread-safe.** Concurrent writes can lose updates or corrupt the structure (in Java 7, concurrent resize could even create an infinite loop).

## ConcurrentHashMap

- Java 8+ design: no global lock. Reads are lock-free (volatile reads). Writes to an empty bucket use **CAS**; writes to a non-empty bucket lock **only that bucket's head node** (`synchronized` on the first node). Resize is done cooperatively by multiple threads.
- **Atomic compound operations** are the point: `computeIfAbsent`, `compute`, `merge`, `putIfAbsent`.

```java
// Wrong: check-then-act race between get and put
if (!counts.containsKey(k)) counts.put(k, 0);
counts.put(k, counts.get(k) + 1);

// Right: atomic per key
counts.merge(k, 1, Integer::sum);

// Per-key lock registry (a pattern you've used)
private final ConcurrentHashMap<String, ReentrantLock> locks = new ConcurrentHashMap<>();
ReentrantLock lock = locks.computeIfAbsent(companyId + ":" + period, k -> new ReentrantLock());
```
- Keep the function passed to `computeIfAbsent` short and **never** modify the same map inside it (can deadlock or throw).
- `size()` is an estimate under concurrency; use `mappingCount()` for large maps.
- `Collections.synchronizedMap` locks the whole map on every call: simpler, much less concurrent; iteration still needs external synchronisation.

> **From your work** — Your supplier-scorecard ranking runs under a `ReentrantLock` keyed by `company:period`, which is exactly the `computeIfAbsent` lock-registry pattern above. Two follow-ups to raise yourself: the registry grows forever unless you remove idle locks (or use a striped lock array, e.g. Guava `Striped`), and an in-JVM lock serialises only within one pod (across pods: a Postgres advisory lock).

## Lists and queues

| Operation | `ArrayList` | `LinkedList` | `ArrayDeque` |
|---|---|---|---|
| get(i) | O(1) | O(n) | n/a |
| add at end | O(1) amortised | O(1) | O(1) amortised |
| add/remove at front | O(n) | O(1) | O(1) |
| remove in middle (given index) | O(n) shift | O(n) to find, O(1) unlink | n/a |
| Memory | Compact array | 2 pointers + object header per node | Compact array |

- **`ArrayList` wins almost always** thanks to CPU cache locality; `LinkedList` is rarely the right answer even for queues.
- Use `ArrayDeque` for stacks and queues (`push/pop`, `offer/poll`). `Stack` is synchronized legacy; avoid it.
- `ArrayList` growth: new capacity = old × 1.5, then copy. Pre-size with `new ArrayList<>(n)` for big loads.

### PriorityQueue
A binary heap in an array: `offer`/`poll` O(log n), `peek` O(1). Iteration order is **not** sorted. Use for top-K (keep a min-heap of size K), scheduling by time, and merging sorted streams.

### Blocking queues (producer–consumer)
- `ArrayBlockingQueue` (bounded, one lock), `LinkedBlockingQueue` (optionally bounded, separate put/take locks), `SynchronousQueue` (hand-off, no capacity), `DelayQueue`, `PriorityBlockingQueue`.
- **Always bound queues** in servers. An unbounded queue turns overload into an `OutOfMemoryError` and hides back-pressure, which is why `Executors.newFixedThreadPool` (unbounded `LinkedBlockingQueue`) is risky.

## Sorted and specialised collections
- `TreeMap`/`TreeSet`: red-black tree, O(log n), sorted by `Comparable` or a `Comparator`. Navigation methods: `floorKey`, `ceilingEntry`, `headMap`, `subMap`: handy for time ranges, consistent-hash rings, and interval lookups.
- `LinkedHashMap`: hash map plus a doubly linked list; **access-order mode** makes an LRU cache trivial:

```java
class LruCache<K, V> extends LinkedHashMap<K, V> {
    private final int capacity;
    LruCache(int capacity) { super(16, 0.75f, true); this.capacity = capacity; } // true = access order
    @Override protected boolean removeEldestEntry(Map.Entry<K, V> e) { return size() > capacity; }
}
```
(Not thread-safe; for production use Caffeine.)
- `EnumMap`/`EnumSet`: array/bit-vector backed; fastest choice for enum keys.
- `WeakHashMap`: entries disappear when keys are no longer strongly referenced (canonicalising caches); `IdentityHashMap` uses `==`.
- `CopyOnWriteArrayList`: every write copies the array; perfect for listener lists (rare writes, frequent iteration), terrible for frequent writes.

## Iteration and modification
- **Fail-fast iterators** (`ArrayList`, `HashMap`) throw `ConcurrentModificationException` when the collection is structurally modified during iteration (other than via the iterator). It's a bug detector, not a thread-safety guarantee.
- Remove while iterating with `iterator.remove()` or `list.removeIf(pred)`.
- **Weakly consistent iterators** (`ConcurrentHashMap`, concurrent queues) never throw and may or may not reflect concurrent changes.

## Immutable and unmodifiable collections
- `List.of`, `Set.of`, `Map.of` (Java 9+): truly immutable, reject nulls, `Set.of`/`Map.of` reject duplicates.
- `Collections.unmodifiableList(list)`: a read-only **view**; changes to the underlying list show through.
- `List.copyOf(list)`: an immutable copy (no copy if already immutable). Use it for defensive copies.
- `Arrays.asList`: fixed-size, write-through to the array; `add` throws `UnsupportedOperationException`.

## Choosing a collection

| You need | Choose |
|---|---|
| Default list | `ArrayList` |
| Stack or queue | `ArrayDeque` |
| Key lookup | `HashMap` (pre-size for bulk loads) |
| Insertion order or LRU | `LinkedHashMap` |
| Sorted keys, range queries | `TreeMap` |
| Concurrent map, atomic per-key updates | `ConcurrentHashMap` with `compute`/`merge` |
| Top-K, scheduling | `PriorityQueue` |
| Producer–consumer between threads | bounded `ArrayBlockingQueue`/`LinkedBlockingQueue` |
| Enum keys | `EnumMap`/`EnumSet` |
| Read-mostly listeners | `CopyOnWriteArrayList` |
| Production cache | Caffeine (bounded, expiry, stats), not a hand-rolled map |

> **From your work** — You used `EnumMap` in the SBTi target engine and `ConcurrentHashMap`-backed structures in the ingestion pipeline. In-memory "startup maps" reloaded via Redis pub/sub on every instance are a good example to discuss: an immutable map swapped atomically through a `volatile` reference is safer than mutating a shared `HashMap` in place.

## Say it

> **30 seconds** — HashMap hashes the key, spreads the bits and indexes a power-of-two bucket array; collisions chain and treeify at 8 entries; it doubles at a 0.75 load factor. ConcurrentHashMap uses CAS for empty buckets and locks only the bucket head otherwise, and its compute and merge methods make per-key updates atomic. ArrayList and ArrayDeque beat LinkedList almost always, and every queue in a server should be bounded.

> **2 minutes** — I pick collections by access pattern. Key lookups go to HashMap, pre-sized for bulk loads because each resize rehashes everything. Insertion order or LRU goes to LinkedHashMap with access order. Range queries go to TreeMap with floor and ceiling. For concurrency I use ConcurrentHashMap and its atomic methods instead of check-then-act, keeping compute functions short. Per-key locks come from a computeIfAbsent registry, which I'd bound or stripe. For producer–consumer work I use bounded blocking queues so overload shows up as back-pressure rather than an OutOfMemoryError. For read-mostly reference data, I build an immutable map and swap the reference atomically. For real caches I use Caffeine, not hand-rolled maps.

## Scenarios

<details class="q"><summary>What happens if every key returns the same hashCode?</summary>

All entries land in one bucket. Before Java 8 that bucket was a linked list, so operations degrade to O(n). Since Java 8 the bucket treeifies once it has 8 entries (if the table is at least 64 buckets; otherwise the table resizes first), giving O(log n), but only if keys are `Comparable`; otherwise the tree falls back to slower ordering by identity hash and class name. Performance is still far worse than a good hash, and this was the basis of hash-flooding denial-of-service attacks.
</details>

<details class="q"><summary>Two threads increment counts in a HashMap with `map.put(k, map.get(k) + 1)`. What can go wrong, and what's the fix?</summary>

Lost updates (both read 5, both write 6), and structural corruption if a resize happens concurrently. Switching to `ConcurrentHashMap` alone doesn't fix the lost update, because get-then-put is still two operations. Use `map.merge(k, 1, Integer::sum)` or `compute`, or a `ConcurrentHashMap<K, LongAdder>` for very hot counters.
</details>

<details class="q"><summary>Design an LRU cache with O(1) get and put. Then make it thread-safe.</summary>

A hash map from key to node plus a doubly linked list ordered by recency: get moves the node to the head; put inserts at the head and evicts the tail when over capacity. In Java, `LinkedHashMap` with `accessOrder = true` and `removeEldestEntry` does exactly this. For thread safety: wrap with a lock (simple; get also mutates order, so even reads need the lock), or in production use Caffeine, which uses a concurrent hash map plus buffered, amortised recency updates and the W-TinyLFU policy.
</details>

<details class="q"><summary>Why does `Executors.newFixedThreadPool(10)` worry you in a server?</summary>

It uses an unbounded `LinkedBlockingQueue`. Under sustained overload, tasks pile up in memory until the JVM runs out of heap, latency explodes silently, and callers never see back-pressure. Build a `ThreadPoolExecutor` with a bounded queue and an explicit rejection policy (such as `CallerRunsPolicy`, which slows the producer).
</details>

## Traps

- Iterating a `HashMap` and expecting a stable order.
- Modifying a list inside a for-each loop.
- `Arrays.asList(...).add(...)`.
- Check-then-act on a `ConcurrentHashMap`.
- Using `LinkedList` as a "faster" list.
- Unbounded queues in servers.
- Mutating a map inside its own `computeIfAbsent`.
