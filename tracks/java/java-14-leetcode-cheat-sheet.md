# LeetCode tips and tricks: the cheat sheet
<!-- day: 9 | short: LeetCode cheat sheet -->

The two modules before this one teach the tools and the patterns. This one is the page you read **ten minutes before the interview**. It answers three questions quickly: **how fast must my solution be**, **which pattern fits this problem**, and **which small tricks save time or bugs**.

> **Analogy** — A doctor doesn't run every test on every patient. They look at the symptoms and narrow it down to two or three likely causes. The constraints and wording of a problem are its symptoms. Read them first and you skip most of the guessing.

## Step 1: read the constraints before anything else

The input size tells you the complexity the interviewer expects. A computer does roughly **10⁸ simple operations per second**, and a test usually has about 1 second. So work backwards from n.

| Constraint | Max operations that fit | Expected complexity | Usually means |
|---|---|---|---|
| n ≤ 10 | n! ≈ 3.6M | O(n!) | Permutations, brute-force every order |
| n ≤ 20 | 2ⁿ ≈ 1M | O(2ⁿ) or O(2ⁿ · n) | Subsets, bitmask DP, backtracking |
| n ≤ 100 | n³ = 10⁶ | O(n³) | Triple loop, Floyd-Warshall, interval DP |
| n ≤ 1,000 (10³) | n² = 10⁶ | O(n²) | Double loop, 2D DP (LCS, edit distance) |
| n ≤ 10⁵ | n log n ≈ 1.7M | O(n log n) | Sort, heap, binary search, TreeMap |
| n ≤ 10⁶ | n = 10⁶ | O(n) | One pass: hash map, two pointers, sliding window, prefix sum |
| n ≤ 10⁹ or more | log n ≈ 30 | O(log n) or O(1) | Binary search on the answer, math |

Other constraints that are clues:

| You see | It tells you |
|---|---|
| Values up to 10⁹, and you add or multiply them | Use `long`; `int` overflows above about 2.1 × 10⁹ |
| "Return the answer modulo 10⁹ + 7" | Counting DP: the number of ways is huge. Apply `% MOD` after every add |
| Only lowercase letters | `int[26]` instead of a HashMap |
| Values in a small range (0 to 100) | Counting sort or buckets instead of a real sort |
| Numbers from 1 to n in an array of size n | Use the array itself as a hash (index marking, cyclic sort) |
| Array is sorted | Binary search or two pointers; almost never a hash map |
| Graph with up to 10⁵ nodes | O(V + E) BFS/DFS; never an adjacency matrix (10¹⁰ cells) |
| Grid up to 1000 × 1000 | O(rows × cols) BFS/DFS, and mark visited cells |

> **Say it** — "n goes up to 10⁵, so O(n²) is about 10¹⁰ operations, which is too slow. I'm aiming for O(n log n) or better." One sentence like this, before coding, shows the interviewer you think about scale.

## Step 2: identify the pattern

### By the shape of the input

| Input | First patterns to try |
|---|---|
| **Sorted array** | Binary search, two pointers |
| Unsorted array, need pairs | HashMap; or sort first, then two pointers |
| **Contiguous subarray / substring** | Sliding window (positives), prefix sum + HashMap (negatives) |
| **Range sum queries** (many) | Prefix sum (static array); Fenwick or segment tree (with updates) |
| Linked list | Dummy head, fast and slow pointers, reverse in place |
| Binary tree | DFS recursion (post-order to combine children); BFS for levels |
| Binary search tree | In-order traversal is sorted; go left or right by value |
| Grid | BFS (shortest), DFS (regions, islands) |
| Graph with dependencies | Topological sort |
| Intervals | Sort by start (merge) or by end (greedy scheduling) |
| Stream of numbers, running median or top k | Heaps (two heaps for a median) |
| Strings with prefixes | Trie |

### By the question being asked

| The question asks for… | Pattern |
|---|---|
| **A pair or triplet** with a sum | HashMap (unsorted) / two pointers (sorted) |
| **Longest / shortest subarray** with a property | Sliding window |
| **Number of subarrays** with sum k | Prefix sum + HashMap |
| **Shortest path**, fewest steps | BFS (equal weights), Dijkstra (weights ≥ 0) |
| **Is it connected?**, how many groups | Union-Find or DFS |
| **Can this order be finished?** | Topological sort (cycle detection) |
| **Next greater / smaller** element | Monotonic stack |
| **k-th largest**, top k | Heap of size k (or quickselect) |
| **All combinations / permutations / subsets** | Backtracking |
| **Min / max cost**, number of ways, "can you reach" with overlapping choices | Dynamic programming |
| **Smallest value that works** / "minimise the maximum" | Binary search on the answer |
| **Max or min of every window of size k** | Monotonic deque |
| **Most items you can fit**, schedule the most meetings | Greedy (prove it), or DP if greedy fails |
| **Find the duplicate / missing** number | XOR, index marking, or Floyd's cycle detection |

### The short version to memorise

- Sorted array → **Binary Search / Two Pointers**
- Finding pairs → **HashMap / Two Pointers**
- Contiguous subarray → **Sliding Window / Prefix Sum**
- Range queries → **Prefix Sum**
- Shortest path → **BFS / Dijkstra**
- Overlapping subproblems → **Dynamic Programming**
- Combinations / permutations → **Backtracking**
- Dependencies → **Topological Sort**
- Top k → **Heap**
- Next greater → **Monotonic Stack**
- Groups / connectivity → **Union-Find**

> **Rule of thumb** — If two patterns seem to fit, pick the one with the simpler code first, and say the other out loud: "This could also be a heap, but since the array is sorted, two pointers gives O(n) with O(1) space."

## Step 3: the questions to ask before coding

Ask a few of these. They often change the solution, and interviewers mark you up for asking.

1. Can the input be **empty**? What should I return then?
2. Can values be **negative** or **zero**? (Breaks sliding window and some greedy choices.)
3. Are there **duplicates**? (Changes backtracking and binary search.)
4. Is the input **sorted**? Can I **modify** it?
5. How large is n, and how large are the values? (Complexity target, overflow.)
6. If there are several answers, which one do you want? **Any one**, or all?

## Brute force first, then improve

Never stay silent while hunting for the perfect answer. Say the brute force in one sentence, give its cost, then improve it.

| Brute force | Bottleneck | Typical fix |
|---|---|---|
| Check every pair, O(n²) | Searching for the partner | HashMap lookup → O(n) |
| Check every subarray, O(n²) or O(n³) | Recomputing sums | Prefix sums or a sliding window → O(n) |
| Search a sorted array linearly | Ignoring the order | Binary search → O(log n) |
| Sort to find top k, O(n log n) | Sorting everything | Heap of size k → O(n log k) |
| Recursion that recomputes, O(2ⁿ) | Same subproblem many times | Memoise → DP, usually O(n²) or better |
| Rescan for the max every window, O(n·k) | Recomputing the window | Monotonic deque → O(n) |

> **Say it** — "The brute force checks every pair, which is O(n²). The repeated work is searching for the second number, so if I store what I've seen in a HashMap, each search is O(1) and the whole thing becomes O(n) time and O(n) space."

## Graphs on one page

Many candidates freeze on graphs only because the vocabulary is unfamiliar. It's simpler than it looks.

| Term | Meaning |
|---|---|
| Node (vertex), edge | A thing, and a link between two things |
| Directed / undirected | One-way arrow, or a two-way link |
| Weighted | Each edge has a cost (distance, time) |
| Adjacency list | `List<List<Integer>>`: for each node, its neighbours. Always use this |
| Degree, in-degree | Number of edges; number of edges coming **in** (used by topological sort) |
| Cycle | A path that comes back to where it started |
| Connected component | A group of nodes that can all reach each other |
| DAG | Directed graph with no cycles: a dependency graph |
| Tree | A connected graph with no cycles: n nodes and exactly n − 1 edges |

### Which graph algorithm?

| Need | Algorithm | Cost |
|---|---|---|
| Visit everything, count regions, detect a path | DFS or BFS | O(V + E) |
| Shortest path, all edges equal | BFS | O(V + E) |
| Shortest path, edges 0 or 1 | 0-1 BFS (deque: 0-cost to the front) | O(V + E) |
| Shortest path, non-negative weights | Dijkstra | O(E log V) |
| Shortest path, negative weights | Bellman-Ford | O(V · E) |
| All-pairs shortest paths, small n | Floyd-Warshall | O(n³) |
| Order tasks with dependencies, detect a cycle | Topological sort (Kahn's) | O(V + E) |
| Connected?, merge groups as edges arrive | Union-Find | almost O(1) per operation |
| Cheapest way to connect everything | Minimum spanning tree (Kruskal = sort edges + Union-Find) | O(E log E) |
| Cycle in an undirected graph | Union-Find, or DFS that ignores the parent | O(V + E) |
| Cycle in a directed graph | Topological sort (fewer than n processed) or DFS with 3 colours | O(V + E) |

### Common graph problems to practise

| Problem | Pattern |
|---|---|
| Number of Islands | DFS/BFS on a grid |
| Clone Graph | DFS + HashMap from old node to new node |
| Rotting Oranges | Multi-source BFS |
| Course Schedule I and II | Topological sort |
| Number of Connected Components / Graph Valid Tree | Union-Find |
| Pacific Atlantic Water Flow | DFS from the borders inward |
| Word Ladder | BFS where each word is a node |
| Network Delay Time | Dijkstra |
| Cheapest Flights Within K Stops | Bellman-Ford with k rounds, or BFS by level |
| Redundant Connection | Union-Find: the first edge joining two already-connected nodes |
| Min Cost to Connect All Points | Minimum spanning tree |

```java
// DFS on an adjacency list (iterative, so very deep graphs can't overflow the stack)
boolean[] seen = new boolean[n];
Deque<Integer> stack = new ArrayDeque<>();
stack.push(start);
seen[start] = true;
while (!stack.isEmpty()) {
    int node = stack.pop();
    for (int next : graph.get(node)) {
        if (!seen[next]) { seen[next] = true; stack.push(next); }
    }
}
```

> **Trap** — A grid **is** a graph: each cell is a node, and its up/down/left/right cells are neighbours. You don't need to build an adjacency list for it; loop over the four directions instead.

## The DSA sanity check

Make sure you can do each of these from memory. Each row links to where it's taught.

| Topic | Can you… | Where |
|---|---|---|
| HashMap and HashSet | Count with `merge`, group with `computeIfAbsent`, solve Two Sum in O(n) | [Data structures](#java-12-leetcode-data-structures) |
| Two pointers | Solve Two Sum II, 3Sum (sort + skip duplicates), Container With Most Water | [Algorithms](#java-13-leetcode-algorithms) |
| Binary search | Write the template without an off-by-one, and binary search on the answer (Koko) | [Algorithms](#java-13-leetcode-algorithms) |
| Greedy | Explain why "earliest end time first" is safe, and show a case where greedy fails | [Algorithms](#java-13-leetcode-algorithms) |
| Graphs | Build an adjacency list, BFS, DFS, topological sort, Union-Find, Dijkstra | This page and [Algorithms](#java-13-leetcode-algorithms) |
| 0/1 knapsack | Write `dp[w] = max(dp[w], dp[w - wt] + val)` with the loop going **backwards**, and explain why | [Algorithms](#java-13-leetcode-algorithms) |
| Sliding window, prefix sum | Know when negatives break the window | [Algorithms](#java-13-leetcode-algorithms) |
| Stack, heap, TreeMap | Monotonic stack, top k with a heap of size k, `floorKey`/`ceilingKey` | [Data structures](#java-12-leetcode-data-structures) |
| Backtracking | Subsets, permutations, combination sum, with the "choose, explore, un-choose" shape | [Algorithms](#java-13-leetcode-algorithms) |
| DP | Say the state, recurrence, base case and order for House Robber, Coin Change and LCS | [Algorithms](#java-13-leetcode-algorithms) |

## Tricks that save time

### Arrays and numbers

| Trick | Code | Use |
|---|---|---|
| Middle without overflow | `lo + (hi - lo) / 2` | Binary search |
| Ceiling division | `(a + b - 1) / b` | Koko, ship capacity |
| Safe "infinity" | `Integer.MAX_VALUE / 2`, or `amount + 1` | DP minimums you add to |
| Mod after each step | `(a + b) % MOD`, `(long) a * b % MOD` | Counting DP |
| Swap without a helper in an array | `int t = a[i]; a[i] = a[j]; a[j] = t;` | Keep it simple; skip XOR swaps |
| Four directions | `int[][] dirs = {{1,0},{-1,0},{0,1},{0,-1}};` | Every grid problem |
| 2D cell to 1D id | `id = r * cols + c`; `r = id / cols`, `c = id % cols` | Union-Find on grids |
| Is in bounds | `r >= 0 && r < rows && c >= 0 && c < cols` | Grids |

### Strings

| Trick | Use |
|---|---|
| `int[26]` counts and `Arrays.equals(a, b)` | Anagrams, permutation in a string |
| Sorted chars as a key: `"eat"` → `"aet"` | Group anagrams |
| `StringBuilder` + `deleteCharAt(len - 1)` | Backtracking over strings |
| Expand around the centre (2n − 1 centres) | Longest palindromic substring in O(n²), no DP table |
| Two pointers from both ends | Valid palindrome |

### Data structures

| Trick | Use |
|---|---|
| `set.add(x)` returns `false` if it was already there | Duplicate check in one call |
| `map.put(0, 1)` before a prefix-sum loop | Counts subarrays that start at index 0 |
| Store **indices** in a monotonic stack or deque, not values | You can still read the value, and you get the distance |
| Dummy head node | No special case for removing the head of a linked list |
| Heap of size k: min-heap for "k largest" | Top k in O(n log k) |
| Two heaps (max-heap for the lower half, min-heap for the upper half) | Running median |
| Sort by end time | Interval scheduling greedy |

### Recursion and DP

| Trick | Use |
|---|---|
| Write the recursion first, then add a memo (`Integer[]` or `HashMap`) | Turns exponential into polynomial |
| Keep only the last one or two values | House Robber, Fibonacci-style DP in O(1) space |
| 0/1 knapsack: loop capacity **down**; unbounded: loop **up** | The most common knapsack bug |
| `dp` array of size n + 1 with `dp[0]` as the empty case | Avoids `i - 1` index errors |

## Complexity to say out loud

| Code shape | Time |
|---|---|
| One loop | O(n) |
| Loop inside a loop over the same data | O(n²) |
| Halving each step | O(log n) |
| Sort, then one pass | O(n log n) |
| Each element enters and leaves a stack/deque once | O(n), even with a `while` inside the `for` |
| Recursion with 2 branches, depth n | O(2ⁿ) |
| Memoised recursion | (number of states) × (work per state) |
| BFS/DFS | O(V + E), or O(rows × cols) on a grid |

Space includes: extra arrays and maps, the queue or stack, and **recursion depth** (O(h) for a tree of height h, which is O(n) for a skewed tree).

> **Trap** — Saying a sliding window with a `while` inside a `for` is O(n²). It's O(n), because `left` only moves forward, so the total work of the inner loop across the whole run is at most n.

## When you're stuck

1. **Do a tiny example by hand** (3–5 elements). Watch what you do; that's often the algorithm.
2. **Ask "what would make this easy?"** If it were sorted? If I knew the answer for the first n − 1 elements? (That second one is DP.)
3. **Go through the pattern list** above out loud. Saying "could this be a sliding window? No, because…" shows your thinking even while stuck.
4. **Solve a simpler version**: no duplicates, or only positive numbers, then extend it.
5. **Ask for a hint politely** after a few minutes: "I'm considering X and Y. Would you push me toward one?" Taking a hint well scores better than silence.

## Testing before you say "done"

- Walk through **your own small example** line by line, tracking variables.
- Then the edge cases: empty, one element, all the same, all negative, already sorted, very large values.
- Check the usual bugs: off-by-one at loop ends, `int` overflow, not copying the list in backtracking, forgetting to mark visited.

> **Remember this** —
> - Constraints first: 10³ → O(n²), 10⁵ → O(n log n), 10⁶ → O(n), 20 → O(2ⁿ).
> - Sorted → binary search or two pointers. Pairs → HashMap. Subarray → window or prefix sum. Shortest path → BFS or Dijkstra. Overlapping choices → DP. All combinations → backtracking.
> - Ask about empty input, negatives, duplicates and sortedness before coding.
> - Brute force out loud first, then name the bottleneck and fix it.
> - Trace a tiny example and the edge cases before saying you're done.

> **30 seconds** — "I start with the constraints: if n is up to 10⁵, I know O(n²) won't pass, so I aim for O(n log n) or O(n). Then I look at the input shape and the question. A sorted array suggests binary search or two pointers, contiguous subarrays suggest a sliding window or prefix sums, shortest steps suggest BFS, and overlapping choices suggest DP. I say the brute force and its cost, identify the repeated work, remove it with the right structure, code it, then trace a small example and the edge cases."

## Practice

<details class="q"><summary>n ≤ 2 × 10⁵ and the problem asks for the number of pairs with a given difference. What complexity, and how?</summary>

O(n²) is 4 × 10¹⁰: too slow. Aim for O(n) or O(n log n). Put counts in a HashMap and for each value look up `value + k` (O(n)), or sort and use two pointers (O(n log n)). Mention the k = 0 case: you need values that appear at least twice.
</details>

<details class="q"><summary>n ≤ 15, "find the minimum cost to visit every city once". What does the constraint tell you?</summary>

n is tiny, so exponential is expected: 2¹⁵ × 15 ≈ 500K states. That's bitmask DP: `dp[mask][last]` = cheapest cost to have visited the cities in `mask`, ending at `last`. It's the travelling salesman problem, and the constraint is the hint.
</details>

<details class="q"><summary>"Longest subarray with sum exactly k", values can be negative. Window or prefix sum?</summary>

Prefix sum + HashMap. With negatives, growing the window doesn't always increase the sum, so a sliding window can't decide when to shrink. Store the **first** index where each prefix sum appeared; at each index i, if `sum - k` was seen at index j, the subarray (j, i] has sum k, with length i − j.
</details>

<details class="q"><summary>You wrote a sliding window with a for loop and a while loop inside. The interviewer says it's O(n²). How do you answer?</summary>

"It's O(n) amortised. `right` moves forward n times, and `left` also only moves forward, at most n times in total across the whole run. So the inner while loop does at most n steps overall, not n per iteration of the for loop. That makes the total 2n, which is O(n)."
</details>

<details class="q"><summary>Graph with 10⁵ nodes and 2 × 10⁵ edges. Why not an adjacency matrix?</summary>

A matrix needs n² = 10¹⁰ cells, which is far beyond memory, and BFS over it would take O(n²). An adjacency list uses O(V + E) memory, here about 3 × 10⁵ entries, and BFS or DFS runs in O(V + E).
</details>

<details class="q"><summary>The answer must be returned "modulo 10⁹ + 7". What two mistakes should you avoid?</summary>

First, taking the modulo only at the end: the intermediate values overflow long before that. Apply it after every addition and multiplication. Second, multiplying two `int`s that are each below 10⁹ + 7: the product can reach about 10¹⁸, so cast to `long` first: `(long) a * b % MOD`.
</details>

## Traps

- Starting to code before reading the constraints.
- Using a sliding window when values can be negative.
- Building an adjacency matrix for a large graph.
- Forgetting `long` and `% MOD`.
- Calling a correct amortised O(n) loop O(n²), or the reverse.
- Silent thinking. Say the brute force, then improve it out loud.
- Saying "done" without tracing an example and the edge cases.
