# LeetCode in Java: algorithm patterns with code
<!-- day: 9 | short: LeetCode algorithms -->

There are thousands of LeetCode problems but only about fifteen patterns behind them. Interviewers aren't checking whether you've seen the exact problem. They're checking whether you can **spot the pattern**, explain why it fits, and write it cleanly. Each pattern below has the **clue** that gives it away, the **idea in one line**, a **template**, **one example problem** fully solved, and **what to say**.

## The routine for every problem (say it out loud)

1. **Repeat the problem and ask about edge cases.** Empty input? Negatives? Duplicates? How big is n?
2. **Give the brute force and its cost.** "Checking every pair is O(n²)." This shows you understand the problem and buys you time.
3. **Spot the pattern and improve.** "Since the array is sorted, two pointers gets this to O(n)."
4. **Code it**, talking as you go.
5. **Walk through a small example** by hand, then the edge cases.
6. **State time and space complexity.**

> **Rule of thumb** — n tells you the target complexity. n ≤ 20 → exponential (backtracking) is fine. n ≤ 1,000 → O(n²) is fine. n ≤ 100,000 or more → you need O(n log n) or O(n).

## Spot the pattern from the clue

| Clue in the question | Pattern |
|---|---|
| Sorted array, find a pair or triplet | Two pointers |
| "Longest/shortest substring or subarray that…" | Sliding window |
| "Sum of a subarray", many range-sum queries | Prefix sum |
| Sorted, or "minimum value that works" | Binary search |
| "Next greater / smaller element" | Monotonic stack |
| Tree or graph, "explore everything" | DFS |
| "Shortest path", "minimum steps", level by level | BFS |
| "All combinations / subsets / permutations" | Backtracking |
| "Order with dependencies", course schedule | Topological sort |
| "Shortest path with weights" | Dijkstra |
| "Top k", "k-th largest" | Heap |
| Overlapping intervals, meetings | Sort, then sweep (intervals) |
| "Pick the locally best and never undo" works | Greedy |
| "Count the ways", "min/max cost", choices that overlap | Dynamic programming |
| "Groups", "connected?" | Union-Find |

## Two pointers

**Idea:** two indices move toward each other (or in the same direction), so you scan once instead of trying every pair.

**Clue:** sorted array, pairs, palindromes, "remove duplicates in place".

### Example: Two Sum II (sorted input)

```java
public int[] twoSum(int[] nums, int target) {
    int left = 0, right = nums.length - 1;
    while (left < right) {
        int sum = nums[left] + nums[right];
        if (sum == target) return new int[]{left + 1, right + 1};
        if (sum < target) left++;      // need bigger: move the small end up
        else right--;                  // need smaller: move the big end down
    }
    return new int[0];
}
// Time O(n), space O(1).
```

## Sliding window

**Idea:** keep a window `[left, right]`. Grow it with `right`; when it breaks a rule, shrink it from `left`. Each index enters and leaves once, so O(n).

**Clue:** "longest / shortest / count of substrings or subarrays where…".

```java
// Template: variable-size window
int left = 0, best = 0;
for (int right = 0; right < n; right++) {
    // 1. add element at right to the window
    while (/* window is invalid */) {
        // 2. remove element at left, then left++
    }
    best = Math.max(best, right - left + 1);   // 3. window is valid: record it
}
```

### Example: Longest Substring Without Repeating Characters

```java
public int lengthOfLongestSubstring(String s) {
    Map<Character, Integer> count = new HashMap<>();
    int left = 0, best = 0;
    for (int right = 0; right < s.length(); right++) {
        char c = s.charAt(right);
        count.merge(c, 1, Integer::sum);
        while (count.get(c) > 1) {                       // duplicate: shrink from the left
            count.merge(s.charAt(left), -1, Integer::sum);
            left++;
        }
        best = Math.max(best, right - left + 1);
    }
    return best;
}
// Time O(n), space O(alphabet).
```

> **Trap** — Sliding window only works when shrinking the window always makes it "more valid" (for example, all numbers are positive). With **negative numbers** in a "subarray sum = k" problem, use prefix sum + HashMap instead.

## Prefix sum

**Idea:** `prefix[i]` = sum of the first `i` elements. Then the sum of `nums[a..b]` is `prefix[b + 1] - prefix[a]`, in O(1).

### Example: Subarray Sum Equals K (works with negatives)

```java
public int subarraySum(int[] nums, int k) {
    Map<Integer, Integer> seen = new HashMap<>();   // prefix sum -> how many times seen
    seen.put(0, 1);                                  // the empty prefix
    int sum = 0, count = 0;
    for (int x : nums) {
        sum += x;
        count += seen.getOrDefault(sum - k, 0);      // an earlier prefix of (sum - k) means a subarray summing to k ends here
        seen.merge(sum, 1, Integer::sum);
    }
    return count;
}
// Time O(n), space O(n).
```

## Binary search

**Idea:** halve the search space each step. Works on any **monotonic** yes/no question, not just "find x in a sorted array".

```java
// Template: find the first index where condition(mid) is true
int lo = 0, hi = n - 1, ans = -1;
while (lo <= hi) {
    int mid = lo + (hi - lo) / 2;      // not (lo + hi) / 2, which can overflow
    if (condition(mid)) { ans = mid; hi = mid - 1; }   // works: try further left
    else lo = mid + 1;
}
```

### Example: Koko Eating Bananas (binary search on the answer)

Koko eats at speed `k` bananas per hour and has `h` hours. Find the smallest `k` that works. Bigger `k` always works if a smaller one does, so the answer is monotonic.

```java
public int minEatingSpeed(int[] piles, int h) {
    int lo = 1, hi = Arrays.stream(piles).max().getAsInt();
    while (lo < hi) {
        int mid = lo + (hi - lo) / 2;
        long hours = 0;
        for (int p : piles) hours += (p + mid - 1) / mid;   // ceil(p / mid) without doubles
        if (hours <= h) hi = mid;        // fast enough: try slower
        else lo = mid + 1;               // too slow
    }
    return lo;
}
// Time O(n log max), space O(1).
```

> **Rule of thumb** — "Minimise the maximum" or "smallest value such that…" almost always means **binary search on the answer**. Ask: "if X works, does X + 1 also work?" If yes, binary search it.

## Monotonic stack

**Idea:** keep a stack whose values only increase (or only decrease). When a new element breaks the order, pop, and each popped element has just found its "next greater" (or smaller) element.

### Example: Daily Temperatures

For each day, how many days until a warmer one?

```java
public int[] dailyTemperatures(int[] temps) {
    int[] res = new int[temps.length];
    Deque<Integer> stack = new ArrayDeque<>();          // indices of days still waiting for a warmer day
    for (int i = 0; i < temps.length; i++) {
        while (!stack.isEmpty() && temps[i] > temps[stack.peek()]) {
            int j = stack.pop();
            res[j] = i - j;                             // day i is j's answer
        }
        stack.push(i);
    }
    return res;                                         // anyone left on the stack stays 0
}
// Time O(n): each index is pushed and popped once.
```

## DFS (depth-first search)

**Idea:** go as deep as possible, then back up. Recursion does the "back up" for you.

**Clue:** islands, connected regions, tree problems, "does a path exist".

### Example: Number of Islands

```java
public int numIslands(char[][] grid) {
    int islands = 0;
    for (int r = 0; r < grid.length; r++)
        for (int c = 0; c < grid[0].length; c++)
            if (grid[r][c] == '1') { islands++; sink(grid, r, c); }
    return islands;
}
private void sink(char[][] g, int r, int c) {
    if (r < 0 || c < 0 || r >= g.length || c >= g[0].length || g[r][c] != '1') return;  // out of bounds or water
    g[r][c] = '0';                         // mark visited by sinking it
    sink(g, r + 1, c); sink(g, r - 1, c); sink(g, r, c + 1); sink(g, r, c - 1);
}
// Time O(rows × cols), space O(rows × cols) for the recursion in the worst case.
```

> **Trap** — Modifying the input grid is a quick way to mark visited. Ask first: "Is it OK to modify the input?" If not, use a `boolean[][] visited`. Also mention that a huge grid could overflow the call stack, and BFS avoids that.

## BFS (breadth-first search)

**Idea:** explore in rings: everything 1 step away, then 2 steps, and so on. The **first time** you reach a node is the shortest path (when every edge costs the same).

### Example: Rotting Oranges (multi-source BFS)

```java
public int orangesRotting(int[][] grid) {
    int rows = grid.length, cols = grid[0].length, fresh = 0, minutes = 0;
    Queue<int[]> q = new ArrayDeque<>();
    for (int r = 0; r < rows; r++)
        for (int c = 0; c < cols; c++) {
            if (grid[r][c] == 2) q.offer(new int[]{r, c});   // every rotten orange starts at once
            else if (grid[r][c] == 1) fresh++;
        }
    int[][] dirs = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
    while (!q.isEmpty() && fresh > 0) {
        int size = q.size();                                 // one minute = one level
        for (int i = 0; i < size; i++) {
            int[] cell = q.poll();
            for (int[] d : dirs) {
                int nr = cell[0] + d[0], nc = cell[1] + d[1];
                if (nr < 0 || nc < 0 || nr >= rows || nc >= cols || grid[nr][nc] != 1) continue;
                grid[nr][nc] = 2;                            // mark when adding, not when polling
                fresh--;
                q.offer(new int[]{nr, nc});
            }
        }
        minutes++;
    }
    return fresh == 0 ? minutes : -1;
}
// Time O(rows × cols).
```

## Backtracking

**Idea:** build a solution one choice at a time. **Choose → explore → un-choose.** It's DFS over a tree of decisions.

```java
// Template
void backtrack(List<List<Integer>> res, List<Integer> path, /* state */) {
    if (/* path is a complete answer */) { res.add(new ArrayList<>(path)); return; }
    for (/* each choice */) {
        path.add(choice);                  // choose
        backtrack(res, path, /* next state */);   // explore
        path.remove(path.size() - 1);      // un-choose
    }
}
```

### Example: Subsets

```java
public List<List<Integer>> subsets(int[] nums) {
    List<List<Integer>> res = new ArrayList<>();
    build(nums, 0, new ArrayList<>(), res);
    return res;
}
private void build(int[] nums, int start, List<Integer> path, List<List<Integer>> res) {
    res.add(new ArrayList<>(path));        // every path is a valid subset
    for (int i = start; i < nums.length; i++) {
        path.add(nums[i]);
        build(nums, i + 1, path, res);     // i + 1: never reuse or go backwards
        path.remove(path.size() - 1);
    }
}
// Time O(n × 2^n): 2^n subsets, each copied in O(n).
```

| Variation | Change |
|---|---|
| Combination Sum (reuse allowed) | recurse with `i` instead of `i + 1` |
| Permutations | loop from 0 every time and skip used items with a `boolean[] used` |
| With duplicates | sort first, then `if (i > start && nums[i] == nums[i - 1]) continue;` |

> **Trap** — `res.add(path)` instead of `res.add(new ArrayList<>(path))` gives you a result full of empty lists, because every entry points at the same list you keep un-choosing.

## Topological sort

**Idea:** order tasks so every task comes after the ones it depends on. Kahn's algorithm: repeatedly take tasks with **no remaining prerequisites**.

### Example: Course Schedule (can all courses be finished?)

```java
public boolean canFinish(int n, int[][] prereqs) {
    List<List<Integer>> graph = new ArrayList<>();
    for (int i = 0; i < n; i++) graph.add(new ArrayList<>());
    int[] indegree = new int[n];                     // how many prerequisites each course still needs
    for (int[] p : prereqs) { graph.get(p[1]).add(p[0]); indegree[p[0]]++; }

    Queue<Integer> q = new ArrayDeque<>();
    for (int i = 0; i < n; i++) if (indegree[i] == 0) q.offer(i);
    int done = 0;
    while (!q.isEmpty()) {
        int course = q.poll();
        done++;
        for (int next : graph.get(course))
            if (--indegree[next] == 0) q.offer(next);   // its last prerequisite is done
    }
    return done == n;                                 // fewer than n means a cycle
}
// Time O(V + E).
```

## Dijkstra (shortest path with weights)

**Idea:** BFS, but with a **priority queue** so you always expand the closest unvisited node. Works only with **non-negative** weights.

### Example: Network Delay Time

```java
public int networkDelayTime(int[][] times, int n, int k) {
    List<List<int[]>> graph = new ArrayList<>();
    for (int i = 0; i <= n; i++) graph.add(new ArrayList<>());
    for (int[] t : times) graph.get(t[0]).add(new int[]{t[1], t[2]});   // {to, weight}

    int[] dist = new int[n + 1];
    Arrays.fill(dist, Integer.MAX_VALUE);
    dist[k] = 0;
    PriorityQueue<int[]> pq = new PriorityQueue<>((a, b) -> Integer.compare(a[1], b[1]));  // {node, distance}
    pq.offer(new int[]{k, 0});
    while (!pq.isEmpty()) {
        int[] cur = pq.poll();
        int node = cur[0], d = cur[1];
        if (d > dist[node]) continue;                       // stale entry: we already found a shorter way
        for (int[] e : graph.get(node)) {
            int nd = d + e[1];
            if (nd < dist[e[0]]) { dist[e[0]] = nd; pq.offer(new int[]{e[0], nd}); }
        }
    }
    int max = 0;
    for (int i = 1; i <= n; i++) {
        if (dist[i] == Integer.MAX_VALUE) return -1;
        max = Math.max(max, dist[i]);
    }
    return max;
}
// Time O(E log V).
```

## Heap: top k

**Idea:** keep only k items in a heap. The heap's top is the one you'd throw out next.

### Example: Top K Frequent Elements

```java
public int[] topKFrequent(int[] nums, int k) {
    Map<Integer, Integer> freq = new HashMap<>();
    for (int x : nums) freq.merge(x, 1, Integer::sum);
    PriorityQueue<Integer> heap = new PriorityQueue<>((a, b) -> freq.get(a) - freq.get(b));  // least frequent on top
    for (int x : freq.keySet()) {
        heap.offer(x);
        if (heap.size() > k) heap.poll();
    }
    int[] res = new int[k];
    for (int i = k - 1; i >= 0; i--) res[i] = heap.poll();
    return res;
}
// Time O(n log k), space O(n).
```

## Intervals

**Idea:** sort by start time. Then one pass: either the next interval overlaps the last one (merge) or it doesn't (start a new one).

### Example: Merge Intervals

```java
public int[][] merge(int[][] intervals) {
    Arrays.sort(intervals, (a, b) -> Integer.compare(a[0], b[0]));
    List<int[]> res = new ArrayList<>();
    for (int[] cur : intervals) {
        if (res.isEmpty() || res.get(res.size() - 1)[1] < cur[0]) res.add(cur);   // no overlap
        else res.get(res.size() - 1)[1] = Math.max(res.get(res.size() - 1)[1], cur[1]);  // overlap: extend
    }
    return res.toArray(new int[0][]);
}
// Time O(n log n) for the sort.
```

## Greedy

**Idea:** at each step, take the choice that looks best **right now** and never go back. Fast and simple, but it's only correct when a local best choice can never hurt you later. You must be able to say **why** it's safe.

### Example: Fractional Knapsack (greedy works)

You can take **part** of an item (like gold dust). Take items in order of value per kg, best first, and take a fraction of the last one.

```java
// items[i] = {value, weight}
public double fractionalKnapsack(int[][] items, int capacity) {
    Arrays.sort(items, (a, b) -> Double.compare((double) b[0] / b[1], (double) a[0] / a[1]));  // best value/kg first
    double total = 0;
    for (int[] it : items) {
        if (capacity == 0) break;
        int take = Math.min(it[1], capacity);
        total += (double) it[0] * take / it[1];   // whole item, or the fraction that fits
        capacity -= take;
    }
    return total;
}
// Time O(n log n).
```

### Example: Non-overlapping Intervals (classic greedy proof)

Remove the fewest intervals so the rest don't overlap. Greedy: always keep the interval that **ends earliest**, because it leaves the most room for the rest.

```java
public int eraseOverlapIntervals(int[][] intervals) {
    Arrays.sort(intervals, (a, b) -> Integer.compare(a[1], b[1]));   // by END time
    int kept = 0, end = Integer.MIN_VALUE;
    for (int[] in : intervals) {
        if (in[0] >= end) { kept++; end = in[1]; }   // fits after the last kept one
    }
    return intervals.length - kept;
}
```

Other classic greedy problems: Jump Game, Gas Station, Assign Cookies, Meeting Rooms II (with a heap), Task Scheduler.

## Dynamic programming (DP)

**Idea:** the answer to a big problem is built from answers to smaller versions of the **same** problem, and those smaller answers repeat. Save each one so you compute it only once.

**Four steps to say out loud:**
1. **State:** "`dp[i]` means…" (the most important sentence in the whole answer).
2. **Recurrence:** how `dp[i]` comes from smaller states.
3. **Base case:** the smallest answers you know directly.
4. **Order:** fill the table so smaller states are ready first. Then return the right cell.

> **Rule of thumb** — Start top-down (recursion + memo) if it's easier to think about, then say "I can turn this into a bottom-up table and often shrink it to O(1) space." Interviewers accept either.

### 1D example: House Robber

You can't rob two houses next to each other. Maximise the total.

```java
public int rob(int[] nums) {
    // dp[i] = best total using houses 0..i
    // dp[i] = max(dp[i-1]          -> skip house i
    //             dp[i-2] + nums[i]) -> rob house i
    int prev2 = 0, prev1 = 0;           // only the last two values are needed, so O(1) space
    for (int x : nums) {
        int cur = Math.max(prev1, prev2 + x);
        prev2 = prev1;
        prev1 = cur;
    }
    return prev1;
}
```

### 0/1 Knapsack (each item once)

`n` items with `weight[i]` and `value[i]`, a bag of capacity `W`. Take each item whole or not at all.

```java
// dp[w] = best value with capacity w, using the items seen so far
public int knapsack(int[] weight, int[] value, int W) {
    int[] dp = new int[W + 1];
    for (int i = 0; i < weight.length; i++) {
        for (int w = W; w >= weight[i]; w--) {          // go BACKWARDS so each item is used at most once
            dp[w] = Math.max(dp[w], dp[w - weight[i]] + value[i]);   // skip it, or take it
        }
    }
    return dp[W];
}
// Time O(n × W), space O(W).
```

Worked example: weights `{10, 20, 30}`, values `{60, 100, 120}`, `W = 50`. Greedy by value per kg (6, 5, 4) takes the 10 kg and 20 kg items for 160, then the 30 kg item doesn't fit in the 20 kg left. DP finds 20 kg + 30 kg = **220**. That's why 0/1 knapsack needs DP.

LeetCode problems that are secretly 0/1 knapsack: **Partition Equal Subset Sum**, **Target Sum**, **Last Stone Weight II**, **Ones and Zeroes**.

### Unbounded knapsack: Coin Change (each coin unlimited)

Same shape, but loop capacity **forwards**, so a coin can be reused.

```java
public int coinChange(int[] coins, int amount) {
    int[] dp = new int[amount + 1];                  // dp[a] = fewest coins to make amount a
    Arrays.fill(dp, amount + 1);                     // "infinity" that can't overflow
    dp[0] = 0;
    for (int a = 1; a <= amount; a++)
        for (int c : coins)
            if (c <= a) dp[a] = Math.min(dp[a], dp[a - c] + 1);
    return dp[amount] > amount ? -1 : dp[amount];
}
// Time O(amount × coins).
```

### 2D example: Longest Common Subsequence

```java
public int longestCommonSubsequence(String a, String b) {
    int[][] dp = new int[a.length() + 1][b.length() + 1];   // dp[i][j] = LCS of a[0..i) and b[0..j)
    for (int i = 1; i <= a.length(); i++)
        for (int j = 1; j <= b.length(); j++)
            dp[i][j] = a.charAt(i - 1) == b.charAt(j - 1)
                    ? dp[i - 1][j - 1] + 1                       // chars match: extend
                    : Math.max(dp[i - 1][j], dp[i][j - 1]);     // drop one char from either string
    return dp[a.length()][b.length()];
}
// Time O(m × n), space O(m × n).
```

| DP family | Examples |
|---|---|
| 1D, look back 1–2 steps | Climbing Stairs, House Robber, Decode Ways |
| 0/1 knapsack | Partition Equal Subset Sum, Target Sum |
| Unbounded knapsack | Coin Change, Coin Change II |
| Two strings (2D) | LCS, Edit Distance |
| Grid paths | Unique Paths, Minimum Path Sum |
| Longest increasing | LIS (O(n²) DP, or O(n log n) with binary search) |

### Greedy or DP? The question to ask

| | Greedy | DP |
|---|---|---|
| Decision | Take the best-looking choice, never revisit | Try every choice, keep the best |
| Speed | Usually O(n log n) | Usually O(n × something) |
| When correct | Only when you can argue the local choice is always safe | Whenever subproblems overlap |
| Test | Try a small counter-example. If greedy fails one, switch to DP. | — |

## Bit tricks (quick wins)

| Trick | What it does |
|---|---|
| `a ^ a = 0`, `a ^ 0 = a` | XOR all numbers to find the **single number** that appears once |
| `n & (n - 1)` | Removes the lowest set bit; `== 0` means n is a power of two |
| `Integer.bitCount(n)` | Number of 1 bits |
| `(n >> i) & 1` | Is bit i set? |
| `1 << i` | A number with only bit i set (handy for subset masks) |

## Complexity cheat sheet

| Operation | Cost |
|---|---|
| HashMap / HashSet get, put | O(1) average |
| TreeMap / PriorityQueue insert, remove | O(log n) |
| Sort | O(n log n) |
| Binary search | O(log n) |
| BFS / DFS on a graph | O(V + E) |
| Subsets / permutations | O(2ⁿ) / O(n!) |
| Recursion depth | counts toward space |

## Traps

- Jumping into code without stating the brute force and the target complexity.
- `(lo + hi) / 2` overflowing; use `lo + (hi - lo) / 2`.
- Sliding window on arrays with negative numbers.
- Marking BFS nodes visited when polled instead of when offered.
- Forgetting to copy `path` in backtracking, or forgetting to un-choose.
- Using greedy without a reason it's safe; test a small counter-example first.
- 0/1 knapsack loop going forwards (that's unbounded).
- Dijkstra with negative weights.
- Forgetting `long` for sums and products.
