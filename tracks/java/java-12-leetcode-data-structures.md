# LeetCode in Java: data structures and their methods
<!-- day: 9 | short: LeetCode data structures -->

In a coding round you don't have time to remember whether it's `peek()` or `top()`, or whether `poll()` throws on an empty queue. This module is a cheat sheet: for each data structure, **when to reach for it**, every method you'll actually use with **what it does and what it returns**, and the **one or two things interviewers notice**.

> **Analogy** — Think of this as your toolbox. A carpenter doesn't think "what is a hammer?" mid-job; they just grab it. The goal here is the same: see "I need the most recent thing" and your hand goes straight to `ArrayDeque` with `push`/`pop`/`peek`.

## How to read the tables

- **Returns** tells you what comes back, including what happens when the structure is empty. This is where most bugs come from.
- In the **When to use it on LeetCode** tables, **#** is the LeetCode problem number and **★** marks the must-know problems: solve those first.
- **Cost** is the time complexity. Say it out loud in the interview; it's free points.
- A quick rule for queues and deques: methods come in pairs. One **throws** an exception when empty or full; the other **returns a special value** (`null` or `false`). On LeetCode, use the safe version (`offer`, `poll`, `peek`) and check for `null` or `isEmpty()` yourself.

| Action | Throws if empty | Returns `null` if empty |
|---|---|---|
| Add | `add(x)` | `offer(x)` returns `false` if full |
| Remove front | `remove()` | `poll()` |
| Look at front | `element()` | `peek()` |

## Pick the structure from the clue in the question

| The question says… | Reach for | Why |
|---|---|---|
| "seen before?", "count of", "pair that sums to" | `HashMap` / `HashSet` | O(1) lookup |
| "valid parentheses", "next greater", "undo", "most recent" | Stack (`ArrayDeque`) | last in, first out |
| "level by level", "shortest path in steps", "in order of arrival" | Queue (`ArrayDeque`) | first in, first out |
| "k largest", "k smallest", "always the next cheapest" | `PriorityQueue` | O(log n) to get the min/max |
| "closest value ≤ x", "sorted while inserting", "range of keys" | `TreeMap` / `TreeSet` | sorted, O(log n) floor/ceiling |
| "sliding window max/min" | `ArrayDeque` as a monotonic deque | both ends in O(1) |
| "build a string in a loop" | `StringBuilder` | `String` is immutable; `+=` copies every time |
| "connected?", "number of groups" | Union-Find (an `int[]`) | near O(1) merge and find |

## The Java Collections Framework hierarchy

Every structure in this module belongs to one family tree. Knowing the tree tells you **which methods an object has** (from its interfaces), **what you can swap it for** (any other class implementing the same interface), and answers several classic interview questions in one picture.

> **Analogy** — Interfaces are job descriptions ("a List keeps order and allows index access"); classes are the people hired to do the job, each with different strengths. `ArrayList` and `LinkedList` both do the List job, one is fast at reading by index, the other at adding to the ends. You write code against the job description (`List<Integer> list = new ArrayList<>()`) so you can swap the person later.

### The Collection side

```flow
title: Collection hierarchy (interfaces → classes)
dir: LR
order: fixed
it: Iterable
co: Collection
li: List
qu: Queue
se: Set
dq: Deque
ss: SortedSet →\nNavigableSet
al: ArrayList [db] @4
ll: LinkedList [db] @4
ad: ArrayDeque [db] @4
pq: PriorityQueue [db] @4
hs: HashSet [db] @4
lhs: LinkedHashSet [db] @4
ts: TreeSet [db] @4
it -> co
co -> li, qu, se
qu -> dq
se -> ss
li -> al, ll
dq -> ll, ad
qu -> pq
se -> hs, lhs
ss -> ts
```

### The Map side (separate: a Map is **not** a Collection)

```flow
title: Map hierarchy (interfaces → classes)
dir: LR
mp: Map
sm: SortedMap →\nNavigableMap
cm: ConcurrentMap
hm: HashMap [db]
lhm: LinkedHashMap [db]
tm: TreeMap [db]
chm: ConcurrentHashMap [db]
em: EnumMap [db]
ht: Hashtable (legacy) [ext]
mp -> hm, em, ht
hm -> lhm
mp -> sm
sm -> tm
mp -> cm
cm -> chm
```

Plain boxes are **interfaces**; coloured boxes are the **classes** you instantiate. Arrows read "is extended or implemented by". Note that `LinkedList` implements **both** `List` and `Deque`, `LinkedHashSet` is a subclass of `HashSet`, and that legacy classes (`Vector`, `Stack`, `Hashtable`) still exist but shouldn't be used in new code.

### What each interface promises

| Interface | Promise | Key methods | Main classes | Reach for it when |
|---|---|---|---|---|
| `Iterable<T>` | Can be looped with for-each | `iterator()`, `forEach` | Everything below | — |
| `Collection<E>` | A group of elements | `add`, `remove`, `contains`, `size`, `isEmpty`, `stream` | Everything below | Writing a method that accepts "any collection" |
| `List<E>` | Ordered, index access, duplicates allowed | `get(i)`, `set(i, x)`, `add(i, x)`, `remove(i)`, `indexOf` | `ArrayList`, `LinkedList` | Sequences, results, backtracking paths |
| `Set<E>` | No duplicates | `add` (returns `false` if present), `contains` | `HashSet`, `LinkedHashSet`, `TreeSet` | "Seen before?", uniqueness |
| `SortedSet` / `NavigableSet` | Set kept in sorted order | `first`, `last`, `floor`, `ceiling`, `lower`, `higher`, `headSet`, `tailSet` | `TreeSet` | Nearest value, sorted unique values |
| `Queue<E>` | Elements wait to be processed | `offer`, `poll`, `peek` | `ArrayDeque`, `PriorityQueue`, `LinkedList` | BFS, scheduling |
| `Deque<E>` | Queue with **both** ends | `offerFirst/Last`, `pollFirst/Last`, `peekFirst/Last`, `push`, `pop` | `ArrayDeque`, `LinkedList` | Stacks, queues, monotonic deques |
| `Map<K,V>` | Key → value, unique keys | `put`, `get`, `getOrDefault`, `containsKey`, `merge`, `computeIfAbsent`, `entrySet` | `HashMap`, `LinkedHashMap`, `TreeMap` | Counting, grouping, lookups |
| `SortedMap` / `NavigableMap` | Map kept sorted by key | `firstKey`, `floorKey`, `ceilingKey`, `headMap`, `tailMap`, `subMap` | `TreeMap` | Nearest key, ordered keys |

### The classes compared

| Class | Backed by | get / contains | add / put | remove | Order when iterating | Nulls |
|---|---|---|---|---|---|---|
| `ArrayList` | Resizable array | O(1) by index; O(n) `contains` | O(1) amortised at end | O(n) (shifts) | Insertion | Yes |
| `LinkedList` | Doubly linked list | O(n) by index | O(1) at either end | O(1) at ends | Insertion | Yes |
| `ArrayDeque` | Circular array | O(1) at ends | O(1) at either end | O(1) at ends | Front to back | **No** |
| `PriorityQueue` | Binary heap (array) | O(1) `peek`; O(n) `contains` | O(log n) | O(log n) `poll`; O(n) `remove(x)` | **Not sorted** | No |
| `HashSet` | `HashMap` (keys only) | O(1) | O(1) | O(1) | None | One |
| `LinkedHashSet` | Hash table + linked list | O(1) | O(1) | O(1) | Insertion | One |
| `TreeSet` | Red-black tree | O(log n) | O(log n) | O(log n) | **Sorted** | No |
| `HashMap` | Array of buckets (lists → trees) | O(1) | O(1) | O(1) | None | One null key |
| `LinkedHashMap` | Hash table + linked list | O(1) | O(1) | O(1) | Insertion (or access order: LRU) | One null key |
| `TreeMap` | Red-black tree | O(log n) | O(log n) | O(log n) | **Sorted by key** | No null keys |
| `ConcurrentHashMap` | Buckets with per-bucket locking + CAS | O(1) | O(1) | O(1) | None | **No** |

### The interview questions this picture answers

| Question | Answer |
|---|---|
| Is `Map` a `Collection`? | **No.** `Map` is its own root; it has collection **views**: `keySet()`, `values()`, `entrySet()` |
| `Collection` vs `Collections`? | `Collection` is the root **interface**; `Collections` is a **utility class** of static methods (`sort`, `reverse`, `max`, `unmodifiableList`, `synchronizedList`) |
| Why `List<Integer> list = new ArrayList<>()` instead of `ArrayList<…> list`? | Program to the interface: you can switch to another `List` without changing callers |
| Why not `Stack`, `Vector`, `Hashtable`? | Legacy (Java 1.0): every method synchronized (slow), and `Stack` extends `Vector`, so it allows index access. Use `ArrayDeque`, `ArrayList`, `HashMap` / `ConcurrentHashMap` |
| `ArrayList` vs `LinkedList`? | `ArrayList` almost always: O(1) index access and cache-friendly. `LinkedList` wins only for frequent adds/removes at the ends or through an iterator, and `ArrayDeque` beats it there too |
| `HashMap` vs `LinkedHashMap` vs `TreeMap`? | No order and fastest / insertion (or access) order / sorted keys with floor and ceiling at O(log n) |
| `Comparable` vs `Comparator`? | `Comparable` is the class's **natural order** (`compareTo`, e.g. `String`, `Integer`); a `Comparator` is an **external** order you pass in (`(a, b) -> b - a`). `TreeMap`, `TreeSet`, `PriorityQueue` and sorts use either |
| What do `HashSet` and `HashMap` need from keys? | Correct `equals` **and** `hashCode` (equal objects must have equal hash codes), and keys that don't change while stored |
| What is fail-fast? | Changing a collection while iterating it with for-each throws `ConcurrentModificationException`. Use `iterator.remove()`, `removeIf`, or collect changes and apply after. Concurrent collections are fail-safe (weakly consistent) |
| `Arrays.asList` vs `List.of` vs `new ArrayList<>(…)`? | `Arrays.asList`: fixed size, backed by the array (`set` works, `add` throws). `List.of`: fully immutable, no nulls. `new ArrayList<>(…)`: a normal mutable copy |
| Thread-safe options? | `ConcurrentHashMap`, `CopyOnWriteArrayList` (read-heavy lists), `ConcurrentLinkedQueue`, `BlockingQueue` (`ArrayBlockingQueue`, `LinkedBlockingQueue`) for producer-consumer; `Collections.synchronizedX` wraps with one lock |

> **Say it** — "The framework has two roots. `Collection`, which extends `Iterable`, splits into `List` for ordered sequences, `Set` for uniqueness with a sorted `NavigableSet` variant, and `Queue` with its double-ended `Deque`. `Map` is a separate root with `NavigableMap` for sorted keys. On LeetCode I mostly use `ArrayList`, `HashMap`, `HashSet`, `ArrayDeque` as both stack and queue, `PriorityQueue` as a heap, and `TreeMap` when I need nearest-key lookups."

> **Trap** — Saying `PriorityQueue` is sorted, or that `HashMap` keeps insertion order. Neither does. Only `poll()` gives a heap's elements in order; use `LinkedHashMap` for insertion order and `TreeMap` for sorted keys.

## Arrays (`int[]`) and the `Arrays` helper

Use when the size is known up front. Fastest structure in Java: no boxing, no resizing.

**When to use it on LeetCode**

**Spot it**: fixed size, indices, "in place", "O(1) extra space", values in the range 1..n.

| # | Problem | How it helps | Time |
|---|---|---|---|
| 167 | ★ Two Sum II | Sorted: two pointers from both ends | O(n) |
| 15 | ★ 3Sum | Sort, fix one, two pointers on the rest; skip duplicates | O(n²) |
| 11 | ★ Container With Most Water | Two pointers; move the shorter wall | O(n) |
| 238 | ★ Product of Array Except Self | Prefix and suffix products, no division | O(n) |
| 303 | Range Sum Query (immutable) | Prefix sum array: `sum(a..b) = p[b+1] - p[a]` | O(1) per query |
| 56 | ★ Merge Intervals | `Arrays.sort` by start, then one pass | O(n log n) |
| 448 | Find All Numbers Disappeared | Values 1..n: mark index `x-1` negative | O(n), O(1) space |
| 41 | First Missing Positive | Cyclic sort: put each x at index x−1 | O(n), O(1) space |
| 189 | Rotate Array | Reverse all, then reverse both parts | O(n), O(1) space |
| 198 | ★ House Robber / 322 Coin Change | `int[]` as the DP table | O(n) / O(n·k) |

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `new int[n]` | Creates an array filled with `0` (`false`, `null` for other types) | the array | O(n) |
| `arr.length` | Size (a field, **no brackets**) | `int` | O(1) |
| `Arrays.sort(arr)` | Sorts ascending in place | `void` | O(n log n) |
| `Arrays.sort(arr, from, to)` | Sorts only `[from, to)` | `void` | O(k log k) |
| `Arrays.sort(objArr, (a, b) -> …)` | Sorts with a comparator (**objects only**, e.g. `Integer[]`, `int[][]`) | `void` | O(n log n) |
| `Arrays.fill(arr, -1)` | Sets every slot to one value | `void` | O(n) |
| `Arrays.copyOf(arr, newLen)` | Copy, padded with zeros or cut short | new array | O(n) |
| `Arrays.copyOfRange(arr, from, to)` | Copy of `[from, to)` | new array | O(k) |
| `Arrays.equals(a, b)` | Same length and same values? | `boolean` | O(n) |
| `Arrays.toString(arr)` | `"[1, 2, 3]"`, handy for debugging | `String` | O(n) |
| `Arrays.binarySearch(arr, x)` | Finds `x` in a **sorted** array | index, or `-(insertionPoint) - 1` if missing | O(log n) |
| `Arrays.stream(arr).sum()` / `.max().getAsInt()` | Quick sum or max | `int` | O(n) |

```java
int[][] intervals = {{5, 6}, {1, 3}, {2, 4}};
Arrays.sort(intervals, (a, b) -> a[0] - b[0]);       // sort by start
Arrays.sort(intervals, (a, b) -> Integer.compare(a[0], b[0]));  // safe from overflow

int[] memo = new int[n + 1];
Arrays.fill(memo, -1);                                // -1 means "not computed yet"

int[][] grid = new int[rows][cols];                   // 2D: grid[r][c]
int[][] dirs = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};    // the 4 neighbours, used in every grid problem
```

> **Trap** — `Arrays.sort(int[], comparator)` does not compile. A comparator only works on object arrays. To sort `int[]` descending, sort ascending and read it backwards, or use `Integer[]`.

> **Trap** — `(a, b) -> a - b` overflows when values are near `Integer.MIN_VALUE`/`MAX_VALUE` (for example `-2³¹ - 1`). If the problem allows huge values, use `Integer.compare(a, b)`. Saying this out loud is a senior signal.

## Strings, `char` and `StringBuilder`

`String` is **immutable**: every `+` makes a new string. Build in a loop with `StringBuilder`.

**When to use it on LeetCode**

**Spot it**: "anagram", "palindrome", "only lowercase letters", "build or decode a string".

| # | Problem | How it helps | Time |
|---|---|---|---|
| 242 | ★ Valid Anagram / 383 Ransom Note | `int[26]` counts, compare or decrement | O(n) |
| 49 | ★ Group Anagrams | Sorted chars (or the count array) as a map key | O(n·k log k) |
| 125 | ★ Valid Palindrome | Two pointers, skip non-alphanumerics | O(n) |
| 5 | ★ Longest Palindromic Substring | Expand around each of 2n−1 centres | O(n²) |
| 151 | Reverse Words in a String | `trim().split("\\s+")`, join in reverse | O(n) |
| 22 | ★ Generate Parentheses / 17 Letter Combinations | `StringBuilder` + `deleteCharAt` in backtracking | O(output) |
| 271 | Encode and Decode Strings | Length prefix: `len + "#" + str` | O(n) |
| 14 | Longest Common Prefix | Compare `charAt(i)` across all words | O(total chars) |

### String

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `s.length()` | Number of chars (**with** brackets, unlike arrays) | `int` | O(1) |
| `s.charAt(i)` | Char at index `i` | `char` | O(1) |
| `s.toCharArray()` | Copy into a `char[]` you can sort or edit | `char[]` | O(n) |
| `s.substring(a, b)` | Chars `[a, b)`; `substring(a)` goes to the end | new `String` | O(b − a) |
| `s.indexOf("ab")` / `s.indexOf('c')` | First position | index, or `-1` | O(n·m) |
| `s.equals(t)` | Same content? (**never `==`**) | `boolean` | O(n) |
| `s.compareTo(t)` | Dictionary order | negative, 0, positive | O(n) |
| `s.split(" ")` / `s.split("\\s+")` | Split by a regex | `String[]` | O(n) |
| `s.trim()` / `s.strip()` | Remove leading/trailing spaces | new `String` | O(n) |
| `s.toLowerCase()` / `toUpperCase()` | Change case | new `String` | O(n) |
| `s.contains("ab")`, `startsWith`, `endsWith` | Checks | `boolean` | O(n·m) |
| `String.valueOf(x)` | Number/char/`char[]` to `String` | `String` | O(n) |
| `String.join(",", list)` | Join with a separator | `String` | O(n) |
| `new String(charArr)` | `char[]` back to `String` | `String` | O(n) |

### StringBuilder

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `sb.append(x)` | Add to the end (any type) | the same `sb` (so you can chain) | O(1) amortised |
| `sb.insert(0, x)` | Add at a position | the same `sb` | O(n) |
| `sb.deleteCharAt(sb.length() - 1)` | Remove last char (backtracking!) | the same `sb` | O(1) at the end |
| `sb.setCharAt(i, c)` | Replace a char | `void` | O(1) |
| `sb.reverse()` | Reverse in place | the same `sb` | O(n) |
| `sb.length()`, `sb.charAt(i)` | Like `String` | `int`, `char` | O(1) |
| `sb.toString()` | Final string | `String` | O(n) |

### Character and number helpers

| Method | What it does | Returns |
|---|---|---|
| `Character.isDigit(c)`, `isLetter(c)`, `isLetterOrDigit(c)` | Type checks (valid palindrome problems) | `boolean` |
| `Character.toLowerCase(c)` | Lowercase a char | `char` |
| `c - 'a'` | Letter to index 0–25 (for `int[26]` counts) | `int` |
| `c - '0'` | Digit char to its number (`'7' - '0'` is `7`) | `int` |
| `(char) ('a' + i)` | Index back to a letter | `char` |
| `Integer.parseInt("42")` | String to `int` | `int` |
| `Integer.MAX_VALUE`, `Integer.MIN_VALUE` | Start values for min/max | `int` |
| `Math.max`, `Math.min`, `Math.abs` | The usual | same type |
| `Long` / `long` | Use when sums or products can pass ~2.1 billion | — |

```java
int[] count = new int[26];                  // faster than a HashMap for lowercase letters
for (char c : s.toCharArray()) count[c - 'a']++;

char[] chars = s.toCharArray();
Arrays.sort(chars);
String key = new String(chars);             // "eat" -> "aet": the anagram group key
```

> **Trap** — `s1 == s2` compares references, not content. It can even pass on small tests (string pooling) and fail on LeetCode's hidden tests. Always `equals`.

> **Rule of thumb** — For "only lowercase letters", an `int[26]` beats a `HashMap<Character, Integer>`: no boxing, and you can compare two of them with `Arrays.equals`.

## ArrayList (`List<Integer>`)

A resizable array. Use when you don't know the size, or when LeetCode wants you to return a `List`.

**When to use it on LeetCode**

**Spot it**: the answer is a `List`, or the size isn't known up front.

| # | Problem | How it helps | Time |
|---|---|---|---|
| 78 | ★ Subsets / 46 Permutations / 39 Combination Sum | `path` + `new ArrayList<>(path)` when saving | O(2ⁿ·n) / O(n!·n) |
| 118 | Pascal's Triangle | Build each row from the previous one | O(n²) |
| 102 | ★ Binary Tree Level Order | One list per level | O(n) |
| 207 | ★ Course Schedule (any graph) | `List<List<Integer>>` adjacency list | O(V+E) |

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `list.add(x)` | Append at the end | `true` | O(1) amortised |
| `list.add(i, x)` | Insert at index (shifts the rest) | `void` | O(n) |
| `list.get(i)` | Element at index | the element | O(1) |
| `list.set(i, x)` | Replace at index | the **old** element | O(1) |
| `list.remove(i)` with an `int` | Remove **by index** | the removed element | O(n) |
| `list.remove(Integer.valueOf(x))` | Remove **by value** (first match) | `boolean` | O(n) |
| `list.remove(list.size() - 1)` | Remove last (backtracking) | the removed element | O(1) |
| `list.size()`, `isEmpty()` | Size checks | `int`, `boolean` | O(1) |
| `list.contains(x)`, `indexOf(x)` | Search | `boolean`, index or `-1` | O(n) |
| `Collections.sort(list)` / `list.sort(null)` | Sort ascending | `void` | O(n log n) |
| `list.sort((a, b) -> b - a)` | Sort with a comparator | `void` | O(n log n) |
| `Collections.reverse(list)` | Reverse in place | `void` | O(n) |
| `Collections.swap(list, i, j)` | Swap two positions | `void` | O(1) |
| `new ArrayList<>(other)` | **Copy** (needed in backtracking) | new list | O(n) |
| `List.of(1, 2)` / `Arrays.asList(1, 2)` | Quick fixed lists | **immutable** / fixed-size | O(n) |

```java
List<List<Integer>> result = new ArrayList<>();
List<Integer> path = new ArrayList<>();
// in backtracking: add a COPY, otherwise every entry points at the same list that later becomes empty
result.add(new ArrayList<>(path));

int[] arr = list.stream().mapToInt(Integer::intValue).toArray();   // List<Integer> -> int[]
```

> **Trap** — `list.remove(3)` on a `List<Integer>` removes **index 3**, not the value 3. To remove the value, write `list.remove(Integer.valueOf(3))`. Interviewers love this one.

> **Trap** — Comparing two `Integer` objects with `==` works for −128 to 127 (cached) and fails above it. Use `.equals()` or unbox to `int`.

## HashMap and HashSet

The most used structure on LeetCode. Turns "search the whole array again" (O(n²)) into "look it up" (O(n)).

**When to use it on LeetCode**

**Spot it**: "seen before?", "count", "pair that sums to", "group by", "first unique", or any O(n²) search you want to make O(n).

| # | Problem | How it helps | Time |
|---|---|---|---|
| 1 | ★ Two Sum | Map value → index; look up `target − x` before inserting | O(n) |
| 217 | ★ Contains Duplicate | `set.add(x)` returns `false` on a repeat | O(n) |
| 128 | ★ Longest Consecutive Sequence | Set of all numbers; only count from x where x−1 is missing | O(n) |
| 49 | ★ Group Anagrams | Map sorted key → list of words | O(n·k log k) |
| 560 | ★ Subarray Sum Equals K | Map prefix sum → count; seed `put(0, 1)` | O(n) |
| 3 | ★ Longest Substring Without Repeating Characters | Map char → last index, jump `left` | O(n) |
| 347 | ★ Top K Frequent Elements | Map value → frequency, then heap or buckets | O(n log k) / O(n) |
| 133 | Clone Graph / 138 Copy List with Random Pointer | Map old node → new node | O(n) |
| 146 | ★ LRU Cache | Map key → node + doubly linked list (or `LinkedHashMap`) | O(1) per op |

### HashMap

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `map.put(k, v)` | Add or overwrite | the **old** value, or `null` | O(1) |
| `map.get(k)` | Look up | the value, or `null` if missing | O(1) |
| `map.getOrDefault(k, 0)` | Look up with a fallback | value or the default | O(1) |
| `map.containsKey(k)` | Is the key there? | `boolean` | O(1) |
| `map.remove(k)` | Delete a key | the removed value, or `null` | O(1) |
| `map.merge(k, 1, Integer::sum)` | **Counting in one line**: adds 1, or puts 1 if missing | the new value | O(1) |
| `map.computeIfAbsent(k, x -> new ArrayList<>()).add(v)` | **Grouping in one line**: creates the list if missing, then adds | the list | O(1) |
| `map.putIfAbsent(k, v)` | Put only if missing | existing value, or `null` | O(1) |
| `map.size()`, `isEmpty()` | Size | `int`, `boolean` | O(1) |
| `map.keySet()`, `values()`, `entrySet()` | Views for looping | `Set`, `Collection`, `Set<Entry>` | O(1) to get |
| `e.getKey()`, `e.getValue()` | Read an entry in a loop | key, value | O(1) |

```java
// Count frequencies
Map<Integer, Integer> freq = new HashMap<>();
for (int x : nums) freq.merge(x, 1, Integer::sum);
// same thing, the older way:  freq.put(x, freq.getOrDefault(x, 0) + 1);

// Group anagrams
Map<String, List<String>> groups = new HashMap<>();
for (String w : words) {
    char[] c = w.toCharArray(); Arrays.sort(c);
    groups.computeIfAbsent(new String(c), k -> new ArrayList<>()).add(w);
}

for (Map.Entry<Integer, Integer> e : freq.entrySet()) {
    System.out.println(e.getKey() + " appears " + e.getValue());
}
```

### HashSet

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `set.add(x)` | Add | `true` if new, **`false` if already there** | O(1) |
| `set.contains(x)` | Is it there? | `boolean` | O(1) |
| `set.remove(x)` | Delete | `true` if it was there | O(1) |
| `set.size()`, `isEmpty()` | Size | `int`, `boolean` | O(1) |
| `new HashSet<>(list)` | Remove duplicates from a list | new set | O(n) |

```java
// "Contains duplicate" in one line of logic: add() tells you if it was already seen
Set<Integer> seen = new HashSet<>();
for (int x : nums) if (!seen.add(x)) return true;
return false;
```

> **Rule of thumb** — `set.add(x)` returning `false` is your "seen before" check for free. No separate `contains` call needed.

> **Trap** — `int[]` as a map key or set element compares by **reference**, so two arrays with the same values are different keys. Convert to a `String` (`Arrays.toString(arr)`) or a `List<Integer>` first.

> **Say it** — "A HashMap gives average O(1) lookups. Worst case is O(log n) per bucket since Java 8, when a bucket with many collisions turns into a red-black tree. Iteration order isn't guaranteed; I'd use `LinkedHashMap` if I needed insertion order, or `TreeMap` for sorted keys."

### Example: Two Sum

```java
public int[] twoSum(int[] nums, int target) {
    Map<Integer, Integer> indexOf = new HashMap<>();      // value -> index
    for (int i = 0; i < nums.length; i++) {
        int need = target - nums[i];
        if (indexOf.containsKey(need)) return new int[]{indexOf.get(need), i};
        indexOf.put(nums[i], i);                           // store AFTER checking, so we don't pair i with itself
    }
    return new int[0];
}
// Time O(n), space O(n). Brute force would be O(n²).
```

## Stack (use `ArrayDeque`)

Last in, first out, like a pile of plates. Use for matching brackets, "next greater element", undo, and turning recursion into a loop.

**When to use it on LeetCode**

**Spot it**: matching pairs, "most recent", undo, nested structure, "next greater/smaller".

| # | Problem | How it helps | Time |
|---|---|---|---|
| 20 | ★ Valid Parentheses | Push the expected closer; pop and compare | O(n) |
| 155 | ★ Min Stack | Second stack holding the minimum so far | O(1) per op |
| 150 | Evaluate Reverse Polish Notation | Push numbers; pop two on an operator | O(n) |
| 739 | ★ Daily Temperatures / 496 Next Greater Element | Monotonic decreasing stack of indices | O(n) |
| 84 | Largest Rectangle in Histogram | Monotonic increasing stack; area on pop | O(n) |
| 394 | ★ Decode String | Stack of counts + stack of partial strings | O(output) |
| 71 | Simplify Path | Push folder names, pop on `..` | O(n) |
| 94 | Binary Tree Inorder (iterative) | Explicit stack replaces recursion | O(n) |

```java
Deque<Integer> stack = new ArrayDeque<>();
```

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `stack.push(x)` | Put on top | `void` | O(1) |
| `stack.pop()` | Take the top off | the top; **throws** if empty | O(1) |
| `stack.peek()` | Look at the top without removing | the top, or **`null`** if empty | O(1) |
| `stack.isEmpty()` | Anything left? | `boolean` | O(1) |
| `stack.size()` | How many | `int` | O(1) |

> **Trap** — The old `Stack` class works but extends `Vector`, so every call is synchronized (slow), and it lets you insert in the middle. Say: "I'll use `ArrayDeque` as a stack; `Stack` is a legacy class." It's a small line that shows you know Java well.

> **Trap** — `ArrayDeque` does **not** allow `null`. Pushing `null` throws. And always check `!stack.isEmpty()` before `pop()`.

### Example: Valid Parentheses

```java
public boolean isValid(String s) {
    Deque<Character> stack = new ArrayDeque<>();
    for (char c : s.toCharArray()) {
        if (c == '(') stack.push(')');           // push the closer we expect to see later
        else if (c == '[') stack.push(']');
        else if (c == '{') stack.push('}');
        else if (stack.isEmpty() || stack.pop() != c) return false;
    }
    return stack.isEmpty();                      // leftover openers mean invalid
}
// Time O(n), space O(n).
```

## Queue (use `ArrayDeque`)

First in, first out, like a ticket line. Use for BFS: level-order traversal and shortest path in an unweighted grid or graph.

**When to use it on LeetCode**

**Spot it**: "level by level", "minimum steps/moves", "spreads each minute", shortest path with equal weights.

| # | Problem | How it helps | Time |
|---|---|---|---|
| 102 | ★ Level Order / 199 Right Side View | BFS, freeze `size` per level | O(n) |
| 994 | ★ Rotting Oranges | Multi-source BFS: all rotten oranges start in the queue | O(rows·cols) |
| 1091 | Shortest Path in Binary Matrix | BFS; the first arrival is the shortest | O(n²) |
| 127 | ★ Word Ladder | BFS where each word is a node | O(n·L²) |
| 207 | ★ Course Schedule (Kahn's) | Queue of courses with zero in-degree | O(V+E) |
| 933 | Number of Recent Calls | Drop timestamps older than the window from the front | O(1) amortised |

```java
Queue<int[]> queue = new ArrayDeque<>();      // int[] holds {row, col} or {node, distance}
```

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `q.offer(x)` | Add to the back | `true` | O(1) |
| `q.poll()` | Remove from the front | the front, or **`null`** if empty | O(1) |
| `q.peek()` | Look at the front | the front, or `null` | O(1) |
| `q.isEmpty()`, `q.size()` | Checks | `boolean`, `int` | O(1) |

> **Rule of thumb** — For level-by-level BFS, read `int size = q.size()` **before** the inner loop. The queue grows while you loop, so reading `q.size()` in the loop condition mixes levels.

```java
// Binary tree level order: the BFS skeleton you'll reuse everywhere
List<List<Integer>> levels = new ArrayList<>();
Queue<TreeNode> q = new ArrayDeque<>();
if (root != null) q.offer(root);
while (!q.isEmpty()) {
    int size = q.size();                        // freeze this level's size
    List<Integer> level = new ArrayList<>();
    for (int i = 0; i < size; i++) {
        TreeNode node = q.poll();
        level.add(node.val);
        if (node.left != null) q.offer(node.left);
        if (node.right != null) q.offer(node.right);
    }
    levels.add(level);
}
```

> **Trap** — `LinkedList` also implements `Queue` and allows `null`, but it's slower (a node object per element). Prefer `ArrayDeque` unless you need `null` values.

## Deque (double-ended queue)

Add and remove at **both** ends in O(1). One object covers stack, queue and the monotonic deque used in sliding window problems.

**When to use it on LeetCode**

**Spot it**: "max/min of every window", or you need to add/remove at both ends.

| # | Problem | How it helps | Time |
|---|---|---|---|
| 239 | ★ Sliding Window Maximum | Monotonic deque of indices, front is the max | O(n) |
| 862 | Shortest Subarray with Sum at Least K | Monotonic deque over prefix sums (works with negatives) | O(n) |
| 1368 | Min Cost to Make a Valid Path in a Grid | 0-1 BFS: cost-0 moves to the front, cost-1 to the back | O(rows·cols) |
| 641 | Design Circular Deque | Add and remove at both ends | O(1) per op |

| Method | What it does | Returns |
|---|---|---|
| `offerFirst(x)` / `offerLast(x)` | Add at the front / back | `true` |
| `pollFirst()` / `pollLast()` | Remove from the front / back | element, or `null` |
| `peekFirst()` / `peekLast()` | Look at the front / back | element, or `null` |
| `push` = `offerFirst`, `pop` = `removeFirst` | Stack methods work on the **front** | — |
| `offer` = `offerLast`, `poll` = `pollFirst` | Queue methods add at back, take from front | — |

### Example: Sliding Window Maximum

Keep indices in the deque with their values **decreasing**. The front is always the max of the window.

```java
public int[] maxSlidingWindow(int[] nums, int k) {
    Deque<Integer> dq = new ArrayDeque<>();       // indices, values decreasing front -> back
    int[] res = new int[nums.length - k + 1];
    for (int i = 0; i < nums.length; i++) {
        if (!dq.isEmpty() && dq.peekFirst() <= i - k) dq.pollFirst();          // left the window
        while (!dq.isEmpty() && nums[dq.peekLast()] < nums[i]) dq.pollLast();  // smaller ones can never be max
        dq.offerLast(i);
        if (i >= k - 1) res[i - k + 1] = nums[dq.peekFirst()];
    }
    return res;
}
// Time O(n): each index enters and leaves once. A heap would be O(n log k).
```

## PriorityQueue (heap)

Always gives you the **smallest** element first (a min-heap) in O(log n). Use for "top k", "k-th largest", merging sorted lists, and Dijkstra.

**When to use it on LeetCode**

**Spot it**: "k-th", "top k", "k closest", "merge sorted", "median", "cheapest/smallest next", "schedule by priority".

| # | Problem | How it helps | Time |
|---|---|---|---|
| 215 | ★ Kth Largest Element | Min-heap of size k; the top is the answer | O(n log k) |
| 973 | ★ K Closest Points to Origin | Max-heap of size k by distance; evict the farthest | O(n log k) |
| 347 | ★ Top K Frequent Elements / 692 Words | Heap by frequency, size k | O(n log k) |
| 23 | ★ Merge K Sorted Lists | Min-heap of list heads; always take the smallest | O(N log k) |
| 295 | ★ Find Median from Data Stream | Two heaps: max-heap low half, min-heap high half | O(log n) add, O(1) median |
| 743 | ★ Network Delay Time (Dijkstra) | Min-heap by distance; skip stale entries | O(E log V) |
| 621 | ★ Task Scheduler / 767 Reorganize String | Max-heap by remaining count | O(n) |
| 253 | ★ Meeting Rooms II | Sort by start; min-heap of end times | O(n log n) |
| 1046 | Last Stone Weight | Max-heap; smash the two largest | O(n log n) |
| 502 | IPO | Sort by capital, max-heap of affordable profits (greedy) | O(n log n) |

| Method | What it does | Returns | Cost |
|---|---|---|---|
| `new PriorityQueue<>()` | **Min**-heap | — | — |
| `new PriorityQueue<>(Collections.reverseOrder())` | **Max**-heap | — | — |
| `new PriorityQueue<>((a, b) -> a[1] - b[1])` | Heap ordered by your rule | — | — |
| `pq.offer(x)` | Add | `true` | O(log n) |
| `pq.poll()` | Remove the smallest (by your order) | element, or `null` | O(log n) |
| `pq.peek()` | Look at the smallest | element, or `null` | O(1) |
| `pq.size()`, `isEmpty()` | Checks | `int`, `boolean` | O(1) |
| `pq.remove(x)` | Remove a specific element | `boolean` | **O(n)**, avoid |
| `new PriorityQueue<>(list)` | Build from a collection | — | O(n) |

```java
PriorityQueue<Integer> minHeap = new PriorityQueue<>();
PriorityQueue<Integer> maxHeap = new PriorityQueue<>((a, b) -> b - a);  // or Collections.reverseOrder()
PriorityQueue<int[]> byDist = new PriorityQueue<>((a, b) -> Integer.compare(a[0], b[0]));
PriorityQueue<Map.Entry<Integer, Integer>> byFreq =
        new PriorityQueue<>((a, b) -> a.getValue() - b.getValue());
```

### Example: Kth Largest Element

Keep a **min**-heap of size k. Its top is the k-th largest.

```java
public int findKthLargest(int[] nums, int k) {
    PriorityQueue<Integer> heap = new PriorityQueue<>();     // min-heap
    for (int x : nums) {
        heap.offer(x);
        if (heap.size() > k) heap.poll();                     // throw away the smallest
    }
    return heap.peek();
}
// Time O(n log k), space O(k). Sorting would be O(n log n).
```

### Example: Merge K Sorted Lists

Put the head of every list in a min-heap. Repeatedly take the smallest node, attach it, and push its `next`.

```java
public ListNode mergeKLists(ListNode[] lists) {
    PriorityQueue<ListNode> heap = new PriorityQueue<>((a, b) -> Integer.compare(a.val, b.val));
    for (ListNode head : lists) if (head != null) heap.offer(head);
    ListNode dummy = new ListNode(0), tail = dummy;
    while (!heap.isEmpty()) {
        ListNode smallest = heap.poll();      // the smallest of all current heads
        tail.next = smallest;
        tail = smallest;
        if (smallest.next != null) heap.offer(smallest.next);   // its list's next candidate
    }
    return dummy.next;
}
// Time O(N log k) for N nodes across k lists; the heap never holds more than k nodes.
```

> **Say it** — "The heap holds one candidate per list, so each pick is O(log k) instead of scanning all k heads."

**Interviewer follow-ups**
- *"Can you do it without a heap?"* Divide and conquer: merge lists in pairs (1+2, 3+4, …), then merge the results, like merge sort. Also O(N log k), with O(1) extra space besides recursion.
- *"Why not merge them one by one?"* The merged list keeps growing, so it's O(N·k).
- *"What if the lists are huge files on disk?"* The same heap idea is the classic **k-way external merge**: keep one buffered reader per file in the heap.

### Example: Find Median from Data Stream (two heaps)

Keep the smaller half in a **max-heap** and the larger half in a **min-heap**, with sizes equal or the lower half one bigger. The median is at the tops.

```java
class MedianFinder {
    private final PriorityQueue<Integer> low = new PriorityQueue<>(Collections.reverseOrder()); // max-heap: smaller half
    private final PriorityQueue<Integer> high = new PriorityQueue<>();                          // min-heap: larger half

    public void addNum(int num) {
        low.offer(num);
        high.offer(low.poll());                     // move the largest of the low half up
        if (high.size() > low.size()) low.offer(high.poll());   // rebalance: low may be bigger by one
    }

    public double findMedian() {
        return low.size() > high.size() ? low.peek() : (low.peek() + (long) high.peek()) / 2.0;
    }
}
// addNum O(log n), findMedian O(1).
```

> **Trap** — Pushing straight into one heap without passing through the other can leave a big number in the low half. The "push to low, move low's top to high, rebalance" dance keeps every low value ≤ every high value.

**Interviewer follow-ups**
- *"What if all numbers are between 0 and 100?"* Use a `int[101]` count array and walk it to the middle: O(1) add, O(100) median.
- *"What if 99% of numbers are in 0–100?"* Count array for that range plus two counters (or small heaps) for the outliers.
- *"Median of a sliding window?"* Two heaps with **lazy deletion** (remember removed values in a map, drop them when they reach the top), or two `TreeMap`s with counts.

### Example: Task Scheduler

Tasks `A A A B B B`, cooldown `n = 2`: the same task needs 2 slots between runs. Greedy: in each round of `n + 1` slots, run the most frequent remaining tasks first.

```java
public int leastInterval(char[] tasks, int n) {
    int[] count = new int[26];
    for (char t : tasks) count[t - 'A']++;
    PriorityQueue<Integer> heap = new PriorityQueue<>(Collections.reverseOrder());   // max-heap of remaining counts
    for (int c : count) if (c > 0) heap.offer(c);

    int time = 0;
    while (!heap.isEmpty()) {
        List<Integer> stillLeft = new ArrayList<>();
        int slots = n + 1, used = 0;
        while (used < slots && !heap.isEmpty()) {       // fill one cooldown round
            int c = heap.poll() - 1;
            if (c > 0) stillLeft.add(c);
            used++;
        }
        heap.addAll(stillLeft);
        time += heap.isEmpty() ? used : slots;          // last round needs no idle padding
    }
    return time;
}
// "AAABBB", n = 2 → A B idle A B idle A B = 8.  Time O(T log 26) ≈ O(T).
```

> **Say it** — "The most frequent task is the bottleneck, so each round I schedule the tasks with the most remaining first; a max-heap gives me that in O(log 26). There's also an O(1)-space formula: `max(tasks.length, (maxCount − 1) × (n + 1) + numberOfTasksWithMaxCount)`."

**Interviewer follow-ups**
- *"Explain the formula."* The most frequent task forms `maxCount − 1` full blocks of `n + 1` slots, plus a final row holding every task tied for the max count. If there are more tasks than those slots, there's no idle time at all, so the answer is just `tasks.length`.
- *"Output the actual order, not just the length?"* Keep the heap, and record each task as it's scheduled; put tasks in cooldown on a queue with the time they're ready again (this is also how Reorganize String #767 is solved).

> **Trap** — Printing or looping over a `PriorityQueue` does **not** give sorted order. Only `poll()` gives elements in order. The internal array is just "heap-ordered".

> **Rule of thumb** — "k largest" → **min**-heap of size k. "k smallest" → **max**-heap of size k. It feels backwards, so say the reason: "the heap's top is the one I'd throw away next."

## TreeMap and TreeSet (sorted)

Like `HashMap`/`HashSet` but kept **sorted** (a red-black tree). Every operation is O(log n). The superpower is "nearest key": floor, ceiling, lower, higher.

**When to use it on LeetCode**

**Spot it**: "closest value ≤ / ≥ x", "sorted while inserting", "booking overlaps", "value at or before time t".

| # | Problem | How it helps | Time |
|---|---|---|---|
| 729 | ★ My Calendar I | `floorKey`/`ceilingKey` to check neighbouring bookings | O(log n) per booking |
| 981 | ★ Time Based Key-Value Store | `floorEntry(t)`: latest value at or before t | O(log n) |
| 220 | Contains Duplicate III | TreeSet of the window; `ceiling(x − t)` | O(n log k) |
| 2034 | Stock Price Fluctuation | TreeMap price → count for max and min | O(log n) |
| 846 | Hand of Straights | TreeMap counts; always start from `firstKey()` | O(n log n) |
| 352 | Data Stream as Disjoint Intervals | `floorKey`/`higherKey` to merge neighbours | O(log n) per add |

| Method | What it does | Returns |
|---|---|---|
| `floorKey(x)` / `floor(x)` | Largest key **≤ x** | key, or `null` |
| `ceilingKey(x)` / `ceiling(x)` | Smallest key **≥ x** | key, or `null` |
| `lowerKey(x)` / `lower(x)` | Largest key **< x** | key, or `null` |
| `higherKey(x)` / `higher(x)` | Smallest key **> x** | key, or `null` |
| `firstKey()` / `first()` | Smallest key | key; **throws** if empty |
| `lastKey()` / `last()` | Largest key | key; **throws** if empty |
| `pollFirstEntry()` / `pollFirst()` | Remove and return the smallest | entry/key, or `null` |
| `headMap(x)` / `tailMap(x)` / `subMap(a, b)` | Keys `< x` / `≥ x` / `[a, b)` | a live view |
| `floorEntry(x)` | Like `floorKey` but gives key **and** value | `Map.Entry`, or `null` |

```java
// Time-based key-value store: "value at or before time t"
TreeMap<Integer, String> history = new TreeMap<>();
history.put(1, "a"); history.put(5, "b");
Map.Entry<Integer, String> e = history.floorEntry(3);    // key 1 -> "a"
String v = (e == null) ? "" : e.getValue();
```

> **Say it** — "If I need sorted order **and** updates as I go, a `TreeMap` gives O(log n) insert and O(log n) nearest-key lookups. Sorting once is fine if the data doesn't change; a heap is fine if I only ever need the min."

## Linked list (`ListNode`)

LeetCode gives you its own node class. You won't use `java.util.LinkedList` for these problems.

**When to use it on LeetCode**

**Spot it**: you're given a `ListNode` head; "in place", "middle", "cycle", "k-th from the end".

| # | Problem | How it helps | Time |
|---|---|---|---|
| 206 | ★ Reverse Linked List | Three pointers: prev, cur, next | O(n) |
| 141 | ★ Linked List Cycle / 142 Cycle II | Fast and slow pointers (Floyd) | O(n), O(1) space |
| 876 | Middle of the Linked List | Fast moves 2, slow moves 1 | O(n) |
| 19 | ★ Remove Nth Node From End | Dummy head + a pointer n steps ahead | O(n) |
| 21 | ★ Merge Two Sorted Lists | Dummy head + `tail` pointer | O(n+m) |
| 143 | ★ Reorder List / 234 Palindrome Linked List | Find middle, reverse second half, merge or compare | O(n) |
| 2 | Add Two Numbers | Walk both lists with a carry | O(n) |
| 25 | Reverse Nodes in k-Group | Reverse k at a time, reconnect | O(n) |

```java
class ListNode { int val; ListNode next; ListNode(int v) { val = v; } }
```

| Trick | What it does |
|---|---|
| `ListNode dummy = new ListNode(0); dummy.next = head;` | A fake head so you never special-case "remove the first node". Return `dummy.next`. |
| `slow = slow.next; fast = fast.next.next;` | Fast and slow pointers: find the middle, detect a cycle |
| `prev = null; while (cur != null) { next = cur.next; cur.next = prev; prev = cur; cur = next; }` | Reverse a list in place |

```java
public ListNode reverseList(ListNode head) {
    ListNode prev = null, cur = head;
    while (cur != null) {
        ListNode next = cur.next;   // 1. save the rest
        cur.next = prev;            // 2. flip the arrow
        prev = cur;                 // 3. move prev forward
        cur = next;                 // 4. move cur forward
    }
    return prev;                    // prev is the new head
}
```

> **Trap** — With fast and slow pointers, the loop guard must be `fast != null && fast.next != null`, in that order. Skip either and you get a `NullPointerException` on lists of odd or even length.

## Binary tree (`TreeNode`)

```java
class TreeNode { int val; TreeNode left, right; TreeNode(int v) { val = v; } }
```

**When to use it on LeetCode**

**Spot it**: you're given a `TreeNode` root. Ask: does the parent need the children's answers (post-order), or do I go level by level (BFS)?

| # | Problem | How it helps | Time |
|---|---|---|---|
| 104 | ★ Maximum Depth / 110 Balanced / 543 Diameter | Post-order: combine left and right answers | O(n) |
| 226 | ★ Invert Tree / 100 Same Tree / 101 Symmetric | Recurse on node (pairs) | O(n) |
| 98 | ★ Validate BST / 230 Kth Smallest in BST | In-order is sorted (or pass min/max bounds) | O(n) |
| 236 | ★ Lowest Common Ancestor | Node where both sides return non-null | O(n) |
| 102 | ★ Level Order / 103 Zigzag | BFS with a queue | O(n) |
| 124 | Binary Tree Maximum Path Sum | Post-order; return one branch, record both | O(n) |
| 297 | Serialize and Deserialize | Pre-order with null markers | O(n) |
| 105 | Construct from Preorder and Inorder | Map value → inorder index | O(n) |

| Traversal | Order | Used for |
|---|---|---|
| Pre-order | node, left, right | copy or serialise a tree |
| **In-order** | left, node, right | a **BST in-order is sorted**: validate a BST, k-th smallest |
| Post-order | left, right, node | heights, diameters, anything where the parent needs the children's answers |
| Level order (BFS) | level by level with a queue | right side view, min depth, zigzag |

```java
public int maxDepth(TreeNode root) {
    if (root == null) return 0;                                  // base case: empty tree
    return 1 + Math.max(maxDepth(root.left), maxDepth(root.right));
}
```

> **Rule of thumb** — Almost every tree answer is: "handle `null`, ask the left subtree, ask the right subtree, combine." Say that sentence and the code writes itself.

## Graph (adjacency list)

LeetCode gives edges as `int[][] edges`. Build a list of neighbours first.

**When to use it on LeetCode**

**Spot it**: "edges", "connections", "prerequisites", grids, "can you reach", "minimum cost path".

| # | Problem | How it helps | Time |
|---|---|---|---|
| 200 | ★ Number of Islands / 695 Max Area | DFS/BFS on the grid, mark visited | O(rows·cols) |
| 133 | ★ Clone Graph | DFS + map old → new | O(V+E) |
| 207 | ★ Course Schedule I / 210 II | Topological sort (in-degree + queue) | O(V+E) |
| 743 | ★ Network Delay Time | Dijkstra with a PriorityQueue | O(E log V) |
| 417 | Pacific Atlantic Water Flow | DFS inward from both borders | O(rows·cols) |
| 127 | ★ Word Ladder | BFS over words | O(n·L²) |
| 787 | Cheapest Flights Within K Stops | Bellman-Ford for k+1 rounds | O(k·E) |
| 785 | Is Graph Bipartite? | BFS/DFS 2-colouring | O(V+E) |

```java
List<List<Integer>> graph = new ArrayList<>();
for (int i = 0; i < n; i++) graph.add(new ArrayList<>());
for (int[] e : edges) {
    graph.get(e[0]).add(e[1]);
    graph.get(e[1]).add(e[0]);          // skip this line if the graph is directed
}
boolean[] visited = new boolean[n];
// weighted: List<List<int[]>> where each int[] is {neighbour, weight}
```

> **Trap** — Mark a node visited **when you add it to the queue**, not when you take it out. Otherwise the same node gets queued many times and BFS slows down badly.

## Union-Find (disjoint set)

Two operations: **find** which group a node belongs to, and **union** two groups. Use for "number of connected components", "redundant connection", "accounts merge".

**When to use it on LeetCode**

**Spot it**: "connected?", "number of groups", edges arrive one by one, "merge accounts".

| # | Problem | How it helps | Time |
|---|---|---|---|
| 323 | ★ Number of Connected Components | Union every edge; count roots | ≈O(E) |
| 261 | ★ Graph Valid Tree | Exactly n−1 edges and no union returns `false` | ≈O(E) |
| 684 | ★ Redundant Connection | First edge whose union returns `false` | ≈O(E) |
| 721 | ★ Accounts Merge | Union emails of the same account | O(N log N) with sorting |
| 547 | Number of Provinces | Union connected cities; count groups | O(n²) |
| 1584 | Min Cost to Connect All Points | Kruskal: sort edges, union if not connected | O(E log E) |

```java
int[] parent = new int[n];
for (int i = 0; i < n; i++) parent[i] = i;              // each node is its own group

int find(int x) {
    if (parent[x] != x) parent[x] = find(parent[x]);   // path compression: point straight at the root
    return parent[x];
}
boolean union(int a, int b) {
    int ra = find(a), rb = find(b);
    if (ra == rb) return false;                         // already connected: this edge makes a cycle
    parent[ra] = rb;
    return true;
}
```

> **Say it** — "With path compression (and union by rank), find and union are almost O(1), technically inverse Ackermann. It's simpler than running BFS again every time an edge is added."

## `Collections` and other helpers

| Method | What it does | Returns |
|---|---|---|
| `Collections.sort(list)` | Sort ascending | `void` |
| `Collections.reverse(list)` | Reverse in place | `void` |
| `Collections.max(coll)` / `min(coll)` | Largest / smallest | element |
| `Collections.frequency(coll, x)` | How many times `x` appears | `int` |
| `Collections.reverseOrder()` | A "descending" comparator | `Comparator` |
| `Collections.emptyList()` | An immutable empty list to return | `List` |
| `Comparator.comparingInt(a -> a[0])` | Comparator by a key | `Comparator` |
| `.thenComparingInt(a -> a[1])` | Tie-breaker | `Comparator` |
| `.reversed()` | Flip the order | `Comparator` |

## Interview habits that score points

- **State the structure and its cost before coding.** "I'll keep a HashMap from value to index, so each lookup is O(1) and the whole thing is O(n)."
- **Say the empty case out loud.** "If the stack is empty when I see a closing bracket, it's invalid."
- **Name the Java-specific choice.** "ArrayDeque, not Stack." "`int[26]` instead of a map because it's only lowercase letters." "`long` because the sum can overflow."
- **Copy when you save.** `new ArrayList<>(path)` in backtracking; never store the list you keep changing.

> **Remember this** —
> - Safe methods: `offer`, `poll`, `peek` return `null` instead of throwing.
> - Stack and queue are both `ArrayDeque`. `push`/`pop` for a stack, `offer`/`poll` for a queue.
> - `PriorityQueue` is a **min**-heap by default; `(a, b) -> b - a` makes it a max-heap.
> - Counting: `map.merge(k, 1, Integer::sum)`. Grouping: `computeIfAbsent(k, x -> new ArrayList<>()).add(v)`.
> - `list.remove(int)` removes by **index**. Strings and `Integer`s compare with `equals`, never `==`.
> - `TreeMap` for "closest key"; `int[26]` for letter counts; `StringBuilder` for building strings.

> **30 seconds** — "For lookups I default to HashMap and HashSet, which are O(1) on average. For last-in-first-out, like matching brackets, I use ArrayDeque as a stack rather than the legacy Stack class. For BFS I use ArrayDeque as a queue. For top-k problems I use a PriorityQueue, which is a min-heap by default, keeping it at size k. And when I need sorted data that changes, or the nearest key, I use a TreeMap with floorKey and ceilingKey in O(log n)."

## Practice

<details class="q"><summary>Draw the Java Collections hierarchy and place ArrayDeque, LinkedList and TreeMap on it.</summary>

`Iterable` → `Collection` → `List`, `Set`, `Queue`. `Queue` → `Deque` → `ArrayDeque`. `LinkedList` implements both `List` and `Deque`. `Map` is a separate root → `SortedMap` → `NavigableMap` → `TreeMap`. Point out that `Map` is not a `Collection`.
</details>

<details class="q"><summary>You remove items from an ArrayList inside a for-each loop and get ConcurrentModificationException. Why, and what are the fixes?</summary>

The iterator is fail-fast: it tracks a modification count and throws if the list changes outside the iterator. Fix with `list.removeIf(x -> …)`, an explicit `Iterator` and `it.remove()`, or by building a new list. Looping by index backwards also works.
</details>

<details class="q"><summary>What's the difference between `pop()` and `poll()` on an `ArrayDeque` that's empty?</summary>

`pop()` (and `remove()`) throws `NoSuchElementException`. `poll()` returns `null`. `peek()` also returns `null`. In an interview, check `isEmpty()` first so the intent is clear either way.
</details>

<details class="q"><summary>You need the 3 most frequent words. Which structures, and what's the complexity?</summary>

A `HashMap<String, Integer>` to count (O(n)), then a **min**-heap of size 3 ordered by count (tie-break by word if asked). For each entry, offer it and poll if the size goes above 3. That's O(n log k). Then poll everything out and reverse, because the min-heap gives the least frequent first. Bucket sort by frequency gets O(n) if k is large.
</details>

<details class="q"><summary>`List<Integer> list = [1, 5, 7]`. What does `list.remove(1)` leave?</summary>

`[1, 7]`. With an `int` argument, `remove` removes by **index**, so it takes out the 5 at index 1. To remove the value 1, write `list.remove(Integer.valueOf(1))`, which leaves `[5, 7]`. The interviewer wants to hear that `remove(int)` is by index.
</details>

<details class="q"><summary>When would you pick a TreeMap over a HashMap plus sorting at the end?</summary>

When you need sorted order or nearest-key queries **while the data is still changing**: for example a calendar booking problem where each new booking must check its neighbours with `floorKey`/`ceilingKey`. If you only need sorted output once at the end, a HashMap plus one sort is simpler and usually faster.
</details>

<details class="q"><summary>Why is `Arrays.sort` on an `int[]` different from sorting an `Integer[]`?</summary>

`int[]` uses dual-pivot quicksort: fast, not stable, and no comparator allowed. Object arrays and `Collections.sort` use TimSort: stable, accepts a comparator, O(n log n) worst case. A quirk worth knowing: an adversarial input can push quicksort toward O(n²) in theory; shuffling first or using `Integer[]` avoids it.
</details>

<details class="q"><summary>Your BFS on a 1000 × 1000 grid times out. What's the usual bug?</summary>

Marking cells visited when you **poll** them instead of when you **offer** them, so each cell is queued by several neighbours. Mark on offer. The other usual suspect: storing visited as a `HashSet<String>` of `"r,c"` keys instead of a `boolean[][]`, which builds a million strings.
</details>

## Traps

- `Stack` instead of `ArrayDeque`, and `pop()` without checking `isEmpty()`.
- `list.remove(x)` when `x` is an `int` (it removes by index).
- `==` on `String` or on `Integer` above 127.
- `(a, b) -> a - b` when values can overflow.
- Looping over a `PriorityQueue` and expecting sorted order.
- Adding `path` instead of `new ArrayList<>(path)` to the result.
- `String +=` in a loop (O(n²)).
- `int` overflow on sums and products; use `long`.
- `arr.length` vs `s.length()` vs `list.size()`.
