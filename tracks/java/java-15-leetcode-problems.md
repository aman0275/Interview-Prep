# LeetCode problems: solutions with short explanations
<!-- day: 10 | short: LeetCode problems -->

Each problem: what it asks, the idea, the Java solution and its cost.

## Top K Frequent Elements (#347)

**Problem:** Return the `k` most frequent numbers in `nums`.
Example: `nums = [1,1,1,2,2,3]`, `k = 2` → `[1,2]`.

**Idea:**
1. Count each number with a `HashMap`.
2. Keep a **min-heap of size k**, ordered by count. When it grows past k, remove the smallest count.
3. The heap is left with the k most frequent numbers.

```java
public int[] topKFrequent(int[] nums, int k) {
    Map<Integer, Integer> count = new HashMap<>();
    for (int x : nums) count.merge(x, 1, Integer::sum);

    PriorityQueue<Integer> heap = new PriorityQueue<>((a, b) -> count.get(a) - count.get(b)); // min-heap by count
    for (int num : count.keySet()) {
        heap.offer(num);
        if (heap.size() > k) heap.poll();      // drop the least frequent
    }

    int[] res = new int[k];
    for (int i = 0; i < k; i++) res[i] = heap.poll();
    return res;
}
```

**Cost:** O(n log k) time, O(n) space.

**Faster way (bucket sort, O(n)):** a count can be at most `n`. Make an array of lists where index = count, put each number in its bucket, then walk from the highest index until you have k numbers.

```java
public int[] topKFrequentBucket(int[] nums, int k) {
    Map<Integer, Integer> count = new HashMap<>();
    for (int x : nums) count.merge(x, 1, Integer::sum);

    List<Integer>[] buckets = new List[nums.length + 1];
    for (var e : count.entrySet()) {
        int c = e.getValue();
        if (buckets[c] == null) buckets[c] = new ArrayList<>();
        buckets[c].add(e.getKey());
    }

    int[] res = new int[k];
    int i = 0;
    for (int c = nums.length; c > 0 && i < k; c--) {
        if (buckets[c] == null) continue;
        for (int num : buckets[c]) if (i < k) res[i++] = num;
    }
    return res;
}
```

## Trapping Rain Water (#42)

**Problem:** Bars of height `height[i]`, each 1 wide. How much water is trapped after rain?
Example: `[0,1,0,2,1,0,1,3,2,1,2,1]` → `6`.

**Idea:** Water above a bar = `min(tallest bar on its left, tallest bar on its right) − its height`.

Use **two pointers**, one at each end, and track `leftMax` and `rightMax`:
- If `height[left] < height[right]`, the left side is the lower wall, so the water at `left` depends only on `leftMax`. Add `leftMax − height[left]`, then move `left` right.
- Otherwise do the same on the right side.

```java
public int trap(int[] height) {
    int left = 0, right = height.length - 1;
    int leftMax = 0, rightMax = 0, water = 0;

    while (left < right) {
        if (height[left] < height[right]) {
            leftMax = Math.max(leftMax, height[left]);
            water += leftMax - height[left];
            left++;
        } else {
            rightMax = Math.max(rightMax, height[right]);
            water += rightMax - height[right];
            right--;
        }
    }
    return water;
}
```

**Cost:** O(n) time, O(1) space.

**Simpler to explain first:** build two arrays, `leftMax[i]` and `rightMax[i]`, then add `min(leftMax[i], rightMax[i]) − height[i]` for each bar. That's O(n) time and O(n) space; the two-pointer version removes the arrays.

## Longest Repeating Character Replacement (#424)

**Problem:** String `s` of uppercase letters. You can change at most `k` characters. Return the length of the longest substring that can be made of one repeated letter.
Example: `s = "AABABBA"`, `k = 1` → `4` (change the `B` in `"AABA"` to get `"AAAA"`).

**Idea:** **Sliding window.** In a window, keep the most common letter and change the rest. The number of changes needed is:

`window length − count of the most frequent letter`

- Grow the window to the right and update the letter counts.
- If the changes needed are more than `k`, shrink the window from the left by one.
- The answer is the biggest valid window seen.

```java
public int characterReplacement(String s, int k) {
    int[] count = new int[26];
    int left = 0, maxFreq = 0, best = 0;

    for (int right = 0; right < s.length(); right++) {
        maxFreq = Math.max(maxFreq, ++count[s.charAt(right) - 'A']);

        while (right - left + 1 - maxFreq > k) {   // too many changes needed
            count[s.charAt(left) - 'A']--;
            left++;
        }
        best = Math.max(best, right - left + 1);
    }
    return best;
}
```

**Cost:** O(n) time, O(1) space (26 counts).

**Note:** `maxFreq` is not lowered when the window shrinks. That's fine: the answer only grows when a letter's count beats the old `maxFreq`, so an old value never gives a wrong answer.
