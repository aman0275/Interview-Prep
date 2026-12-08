# Core Java for senior interviews: the language, generics and modern Java
<!-- day: 1 | short: Language and modern Java -->

Senior Java interviews rarely ask "what is polymorphism?". They ask why `equals` and `hashCode` must agree, why a `List<Integer>` isn't a `List<Number>`, what records and sealed types buy you, and what changed between Java 11 (what you run in production) and Java 17/21 (what most teams are moving to). This module covers the language questions that separate "uses Java" from "understands Java".

> **From your work** — Your production backend is Java 11 on Spring Boot 2.7, about 169K lines across ~1,800 files, and you've also worked in Java at Hashedin (Amazon eInvoice APIs, Elevance FileNet services). Expect the question "what would you gain by moving to Java 17 or 21?" Have a concrete answer: records for DTOs, pattern matching and switch expressions for your processor families, virtual threads for blocking I/O, and Spring Boot 3 (which requires Java 17 and the `jakarta.*` namespace).

## Object basics that still get asked

### equals and hashCode
**The contract:** if `a.equals(b)` then `a.hashCode() == b.hashCode()`. The reverse doesn't have to hold (collisions are allowed).

Why it matters: `HashMap` and `HashSet` find the bucket with `hashCode()`, then compare with `equals()`. Override `equals` without `hashCode` and two "equal" objects land in different buckets, so `set.contains(equalCopy)` returns false even though an equal object is in the set.

```java
public final class Money {
    private final long amountMinor;
    private final String currency;

    @Override public boolean equals(Object o) {
        if (this == o) return true;
        if (!(o instanceof Money)) return false;
        Money m = (Money) o;
        return amountMinor == m.amountMinor && currency.equals(m.currency);
    }
    @Override public int hashCode() { return Objects.hash(amountMinor, currency); }
}
```

**Traps interviewers probe:**
- **Mutable fields in hashCode:** put an object in a `HashSet`, mutate a field used by `hashCode`, and the set can no longer find it. Keys should be immutable.
- **JPA entities:** don't base `equals`/`hashCode` on a generated ID that is null before persist (the hash changes after save). Use a natural/business key, or ID-based equality with a constant `hashCode`.
- `instanceof` vs `getClass()`: `instanceof` allows subclass equality (can break symmetry); `getClass()` is strict. Making the class `final` sidesteps the debate.

### Immutability
An immutable class: `final` class (or private constructor), all fields `private final`, no setters, defensive copies of mutable inputs and outputs (`List.copyOf`).

**Why seniors care:** immutable objects are thread-safe without locks, safe as map keys, easy to cache and reason about. `String`, `Integer`, `BigDecimal`, `LocalDate` and records are immutable.

### String essentials
- Strings are immutable; literals are **interned** in the string pool, so `"a" == "a"` may be true but never rely on `==` for strings.
- Concatenation in a loop creates garbage; use `StringBuilder` (the compiler already optimises simple `+` expressions, with `invokedynamic` since Java 9).
- Since Java 9, **compact strings** store Latin-1 strings with 1 byte per character.

### Pass-by-value
Java is always pass-by-value. For objects, the value passed is the reference, so a method can mutate the object but can't make the caller's variable point to a new object.

## Exceptions

| Type | Examples | Use for |
|---|---|---|
| Checked (`Exception`) | `IOException`, `SQLException` | Recoverable conditions the caller must handle |
| Unchecked (`RuntimeException`) | `IllegalArgumentException`, `IllegalStateException`, `NullPointerException` | Programming errors, violated preconditions |
| `Error` | `OutOfMemoryError`, `StackOverflowError` | JVM problems; don't catch |

**Senior opinions you can state:**
- Modern frameworks (Spring) favour unchecked exceptions; checked exceptions don't compose with lambdas and streams.
- Never swallow exceptions (`catch (Exception e) {}`); at minimum log with context and rethrow or translate.
- Translate at boundaries: a repository throws a data exception; the service translates it into a domain exception; a `@ControllerAdvice` maps it to an HTTP status.
- `try-with-resources` for anything `AutoCloseable`; suppressed exceptions are kept on the primary one.
- **Spring transactions roll back only on unchecked exceptions by default.** A checked exception commits unless you set `rollbackFor`. A classic production bug.

> **From your work** — Your best RCA story is an exception-handling lesson: a client converted every failure into an empty list, so a transport error looked like "no match", rows were skipped without a failure reason, and an upload with zero rows and zero failures was marked SUCCESS. The fix was to stop translating errors into empty results and to record a reason at every skip. In a Java interview, use it to show why "catch and return empty" is dangerous.

## Generics

### Why generics exist
Compile-time type safety and no casts: `List<String>` can only hold strings, checked by the compiler.

### Type erasure
Generic types are erased at runtime: `List<String>` and `List<Integer>` are both `List` in bytecode. Consequences:
- You can't do `new T()`, `T.class`, `instanceof List<String>`, or create a generic array `new T[]`.
- You can't overload `void f(List<String>)` and `void f(List<Integer>)` (same erasure).
- Frameworks recover type information from declarations (field types, superclass type arguments), which is how Jackson's `TypeReference<List<Foo>>` works.

### Variance and PECS
`List<Integer>` is **not** a `List<Number>` (generics are invariant). If it were, you could add a `Double` to a list of integers.

Wildcards fix this:
- `List<? extends Number>`: a **producer**; you can read `Number`s from it, but can't add (except null).
- `List<? super Integer>`: a **consumer**; you can add `Integer`s, but reads give `Object`.
- **PECS: Producer Extends, Consumer Super.** `Collections.copy(List<? super T> dest, List<? extends T> src)`.

```java
static double sum(Collection<? extends Number> nums) {   // reads: extends
    double s = 0; for (Number n : nums) s += n.doubleValue(); return s;
}
static void fill(List<? super Integer> out) {           // writes: super
    for (int i = 0; i < 3; i++) out.add(i);
}
```

### Bounded types
`<T extends Comparable<? super T>> T max(Collection<? extends T> c)`: T must be comparable to itself or a supertype. Reading this signature fluently is a senior signal.

## Functional Java: lambdas, streams and Optional

### Lambdas and functional interfaces
- A lambda implements a **functional interface** (one abstract method): `Function<T,R>`, `Supplier<T>`, `Consumer<T>`, `Predicate<T>`, `BiFunction`, `UnaryOperator`.
- Captured local variables must be **effectively final**.
- Method references: `String::length`, `this::process`, `ArrayList::new`.

### Streams
```java
Map<String, Double> emissionsByCategory = activities.stream()
    .filter(a -> a.getStatus() == Status.APPROVED)
    .collect(Collectors.groupingBy(Activity::getCategory,
             Collectors.summingDouble(Activity::getEmissionsKg)));
```
- **Lazy:** intermediate operations (`filter`, `map`) don't run until a terminal operation (`collect`, `forEach`, `reduce`).
- **Single use:** a stream can't be consumed twice.
- **Stateless lambdas:** don't mutate external state inside `map`/`filter`.
- `Collectors.toMap` throws on duplicate keys unless you pass a merge function; it also rejects null values.
- **Parallel streams** use the common `ForkJoinPool`: fine for CPU-bound work on large in-memory data, harmful for blocking I/O (starves the shared pool) and inside servers handling many requests. Covered in the concurrency modules.
- Streams are not always faster than loops; they're about clarity. Hot loops on primitives may prefer `IntStream` or plain loops.

### Optional
- Use `Optional` as a **return type** for "might be absent" (`findById`).
- Don't use it for fields, parameters, or collections (return an empty list instead).
- Prefer `orElseGet(() -> expensive())` over `orElse(expensive())`, because `orElse` always evaluates its argument.
- `optional.get()` without a check is just a `NullPointerException` with extra steps; use `orElseThrow`.

## Modern Java: 11 → 17 → 21

| Version | Features to know | Why it matters |
|---|---|---|
| 8 (2014) | Lambdas, streams, `Optional`, `java.time`, default methods | The baseline of modern Java |
| 9–11 (LTS) | Modules (JPMS), `var` (10), `List.of`/`Map.of`, HTTP Client, `String.isBlank/strip/lines`, single-file `java Foo.java`, container awareness | Java 11 is what you run in production |
| 14–17 (LTS) | **Records**, **switch expressions**, **text blocks**, **pattern matching for instanceof**, **sealed classes**, helpful NPE messages | Less boilerplate; safer domain modelling |
| 21 (LTS) | **Virtual threads**, **pattern matching for switch**, **record patterns**, sequenced collections, generational ZGC | Simple blocking code at high concurrency |

### Records
```java
public record EmissionFactor(String id, String unit, BigDecimal kgCo2ePerUnit) {
    public EmissionFactor {                       // compact constructor: validate
        Objects.requireNonNull(id);
        if (kgCo2ePerUnit.signum() < 0) throw new IllegalArgumentException("negative factor");
    }
}
```
- Immutable data carriers: private final fields, canonical constructor, accessors (`id()`), `equals`, `hashCode`, `toString` generated.
- Great for DTOs, events, value objects and map keys. **Not** for JPA entities (entities need a no-arg constructor, mutability and proxies).

### Sealed types and pattern matching
```java
public sealed interface PaymentResult permits Succeeded, Failed, Pending {}
public record Succeeded(String pspRef) implements PaymentResult {}
public record Failed(String reason) implements PaymentResult {}
public record Pending() implements PaymentResult {}

String describe(PaymentResult r) {
    return switch (r) {                              // Java 21: exhaustive, no default needed
        case Succeeded s -> "paid " + s.pspRef();
        case Failed f    -> "failed: " + f.reason();
        case Pending p   -> "waiting";
    };
}
```
- The compiler knows every subtype, so the switch is **exhaustive**: add a new subtype and every switch that doesn't handle it fails to compile. That's algebraic data types in Java, a safer alternative to visitor patterns and `instanceof` chains.

### var
Local type inference: `var list = new ArrayList<String>();`. Use it when the type is obvious from the right side; avoid it when it hides meaning (`var x = service.process();`).

### Virtual threads (preview of the concurrency modules)
`Executors.newVirtualThreadPerTaskExecutor()` gives each task a cheap thread managed by the JVM, so blocking I/O code scales to hundreds of thousands of concurrent tasks without reactive programming. Spring Boot 3.2+ enables them with `spring.threads.virtual.enabled=true`.

### Migration 11 → 17/21 (what you'd actually do)
1. Upgrade build tooling and dependencies (Lombok, MapStruct, Mockito, Hibernate versions that support the new JDK).
2. Fix removed or encapsulated internals (`--add-opens` warnings, removed Java EE modules already gone in 11).
3. Spring Boot 3 requires Java 17 and moves `javax.*` to `jakarta.*` (persistence, validation, servlet): an automated rewrite with OpenRewrite helps.
4. Run the test suite and canary in production; compare GC and latency metrics.

## Say it

> **30 seconds** — I treat equals and hashCode as a pair and keep keys immutable. Generics are erased at runtime and invariant, so I use PECS wildcards for flexible APIs. I use streams for clarity, not speed, and avoid parallel streams for I/O. Optional is a return type only. On modern Java, records, sealed types and pattern matching remove boilerplate and make illegal states unrepresentable, and virtual threads in 21 let simple blocking code scale.

> **2 minutes** — Our production code is Java 11, so the things I lean on daily are immutability for anything shared or used as a key, unchecked exceptions translated at layer boundaries, and streams with collectors for transformations. I know the sharp edges: toMap throwing on duplicates, orElse evaluating eagerly, and Spring transactions not rolling back on checked exceptions. Moving to 17 or 21, I'd use records for DTOs and events, sealed interfaces with exhaustive switches for our processor families so adding a category forces every switch to handle it, text blocks for native SQL, and virtual threads for our blocking I/O paths. The migration needs Spring Boot 3, which means Java 17 plus the javax-to-jakarta rename, which OpenRewrite automates.

## Scenarios

<details class="q"><summary>A HashSet contains an object, but `set.contains(obj)` returns false for the same instance. How?</summary>

The object was mutated after insertion, changing a field used in `hashCode()`. The set looks in the bucket for the new hash, but the object sits in the bucket for the old one. Fix: make keys immutable, or remove, mutate, and re-add. It can also happen when `hashCode` isn't overridden consistently with `equals` and you're checking with an "equal" but different instance.
</details>

<details class="q"><summary>Why can't you pass a `List<Integer>` to a method taking `List<Number>`, and how do you fix the signature?</summary>

Generics are invariant: if it were allowed, the method could add a `Double` to your integer list, breaking type safety. If the method only reads, declare `List<? extends Number>`. If it only writes integers, `List<? super Integer>`. That's PECS.
</details>

<details class="q"><summary>A service method annotated @Transactional throws a checked exception, and the data is still saved. Why?</summary>

By default Spring rolls back only for `RuntimeException` and `Error`. Checked exceptions commit the transaction. Use `@Transactional(rollbackFor = Exception.class)`, or throw unchecked domain exceptions. (Also check the method isn't being called from the same class, which bypasses the proxy entirely; see the Spring module.)
</details>

<details class="q"><summary>When would you use a record, and when not?</summary>

Use records for immutable data: DTOs, API responses, events, value objects, composite map keys, results of queries (Spring Data projections). Don't use them for JPA entities (need no-arg constructors, mutable state, lazy-loading proxies), or for classes with significant behaviour and invariants that change over time.
</details>

## Traps

- Overriding `equals` without `hashCode`.
- Mutable map keys.
- `Optional` fields and parameters.
- `orElse(expensiveCall())`.
- `Collectors.toMap` without a merge function on data that can contain duplicates.
- Parallel streams for I/O.
- Assuming checked exceptions roll back Spring transactions.
- Records as JPA entities.
