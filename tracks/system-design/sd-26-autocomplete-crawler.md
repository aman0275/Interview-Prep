# Design search autocomplete (typeahead) and a web crawler
<!-- day: 16 | short: Autocomplete and crawler -->

Two classic "search" designs, paired because both teach the same lesson: **do the heavy work ahead of time**. **Autocomplete** serves the top suggestions for a prefix in under ~50 ms, using an index built offline from query logs. **A web crawler** fetches billions of pages politely, without duplicates, and without getting trapped, to build the data a search engine indexes.

**Patterns:** precomputation · scaling reads · batch pipelines · deduplication · queues and rate limiting.

## The story: every keystroke is a request

Type "how to b" into a search box. In the time it takes your finger to reach the next key, the box has already suggested "how to boil an egg", "how to burp a baby" and "how to block a number". That's one request per keystroke, from hundreds of millions of people, each answered in a few tens of milliseconds. Nobody is computing "the most popular searches starting with *how to b*" at that moment: the answer was **computed hours ago** and is sitting in memory, waiting.

The crawler's story is older. In 1994, an early web robot hammered a researcher's server so hard that he proposed a simple file, `robots.txt`, where websites could tell crawlers what to leave alone. Politeness has been a core crawler requirement ever since.

> **In the wild** — The robots exclusion standard (`robots.txt`) began as that 1994 proposal by Martijn Koster and became an official internet standard in 2022. Search engines also publicly describe filtering autocomplete predictions for violent, hateful or dangerous content, which is why "filter unsafe suggestions" is a real requirement, not a nice-to-have.

## Part A. Search autocomplete

### Phase 1. Understand
- As the user types, show the top 5–10 completions for the prefix, ranked by popularity (optionally personalised and fresh).
- **p99 under ~50 ms** end to end, because it fires on every keystroke.
- **Numbers:** 10B searches a day × ~6 keystrokes = ~60B suggestion requests a day → **~700K a second**, over 1M at peak.
- Suggestions can be minutes to hours stale; trending terms should appear within ~15 minutes.
- Filter offensive or unsafe suggestions.

**Conclusion:** "A million requests a second with a 50 ms budget means each request must be a single in-memory lookup. All ranking work happens offline."

### Phase 3. Design: the data structure

> **Bad** — **`SELECT query FROM searches WHERE query LIKE 'sys%' ORDER BY count DESC LIMIT 5`** on every keystroke. Scans huge ranges and sorts per request: hopeless at a million a second.

> **Good** — **A trie.** Characters along paths; every node is a prefix. But answering "top 5 for `sys`" means walking every descendant and sorting, which is still too slow for short prefixes with millions of completions.

> **Great** — **A trie with top-K cached at every node,** or simply **a map from prefix to its top-K list** (`"sys" → [...]`), which is the flattened trie. A lookup is one walk or one key fetch. Memory is controlled by capping prefix length (say 20 characters), storing references instead of strings, and pruning rare queries. The prefix map shards neatly by prefix and fits in Redis or a custom in-memory store.

> **Analogy** — A dictionary with thumb tabs, where each tab also has a sticky note listing the five most-looked-up words in that section. You don't read the section; you read the note.

```flow
title: Autocomplete: offline build, online serve
u: Browser / app\n(debounce, local cache) [client]
cdn: CDN / edge cache\nshort prefixes [store]
s: Suggest service
idx: Prefix → top-K\n(in-memory shards) [cache]
log: Query logs [queue]
agg: Aggregation job\n(hourly + streaming) [worker]
b: Index builder [worker]
st: Snapshot store\n(S3) [store]
u -> cdn : GET /suggest?q=sy
cdn -> s : miss
s -> idx
u --> log : searches
log --> agg
agg -> b : counts per query
b -> st : new snapshot
st -> idx : load + swap
```

### Phase 4. Deepen

#### The build pipeline (offline)
1. Search logs flow into a stream (Kafka).
2. An aggregation job counts queries per time window (hourly batch, plus streaming for trends), with **time decay** so recent queries count more.
3. A builder generates prefix → top-K for all prefixes, applies filters (blocklists, safety models), and writes an **immutable snapshot**.
4. Serving nodes load the new snapshot in the background and **swap atomically**. No in-place updates on the hot path.

#### Serving (online)
- Shard by prefix (first 1–2 characters, with hot prefixes like `a` and `s` split further), or replicate the whole index if it fits in memory after pruning (it often does).
- **Short prefixes are the hottest and most cacheable:** cache 1–3 character results at the CDN and in the browser for minutes.
- On the client: **debounce** (wait ~100 ms after typing pauses), cancel stale requests, and cache results per prefix for the session. This alone can cut requests by half or more.
- **Personalisation:** merge the global list with the user's own recent searches at request time (small, per-user data).

#### Freshness and trending
A streaming job (Flink) counts queries over the last 15–60 minutes and flags terms whose rate jumped versus their baseline. Trending entries come from a small separate index merged at request time, rather than rebuilding the whole structure.

## Part B. Web crawler

### Phase 1. Understand
- Start from seed URLs; download pages; extract links; repeat. Store content for indexing.
- **Numbers:** 1B pages a month → ~400 pages a second on average; plan for ~1,000. ~100 KB of HTML per page → **100 TB a month**. The URL frontier holds billions of URLs: on disk with an in-memory front.
- **Politeness:** respect `robots.txt`; never overload a single host.
- **Dedupe:** don't fetch the same URL twice in a cycle; detect duplicate content at different URLs.
- **Robustness:** survive spider traps, malformed HTML and slow servers.
- **Freshness:** recrawl pages according to how often they change.

### Phase 3. Design

```flow
title: Web crawler pipeline
seed: Seed URLs [client]
fr: URL frontier\npriority + per-host queues [queue]
dns: DNS cache [cache]
fe: Fetchers\n(robots-aware) [worker]
st: Content store\n(S3) [store]
p: Parser +\nlink extractor [worker]
cd: Content dedup\n(SimHash) [cache]
ud: URL seen?\n(Bloom filter) [cache]
seed -> fr
fr -> fe : next polite URL
fe -> dns
fe -> st : raw page
fe -> p
p -> cd
p -> ud : new links
ud -> fr : unseen URLs
```

### Phase 4. Deepen

#### Deep dive 1: the URL frontier (priority and politeness)

> **Bad** — **One global FIFO queue.** A page with 500 links to the same site queues 500 consecutive fetches of that site: a thousand fetchers hit one small server at once. That's the 1994 story.

> **Good** — **A per-host rate limit** checked before each fetch. Polite, but fetchers waste time picking URLs they then can't fetch, and important pages wait behind unimportant ones.

> **Great** — **Two layers of queues.** **Front queues** order by priority (page importance such as PageRank, change frequency, depth). **Back queues** hold URLs for **one host each**, and a heap records the earliest time each host may be fetched again (say one request a second, or the robots `Crawl-delay`). A fetcher takes the host whose time has come, fetches one URL, and puts the host back with its next allowed time. Thousands of fetchers, and no site is ever hammered.

#### Deep dive 2: dedupe
- **URL dedupe:** normalise URLs (lowercase host, strip fragments and tracking parameters, sort query parameters), then check a **Bloom filter** of seen URLs: billions of entries in a few GB. A false positive skips one page, which is acceptable. Back it with a durable store for exact checks if needed.
- **Content dedupe:** hash page content for exact duplicates, and **SimHash or MinHash** for near-duplicates (the same article with different ads), comparing fingerprints by small Hamming distance.

#### Deep dive 3: robustness and traps
- **Spider traps:** infinite calendars ("next month" forever), session IDs in URLs, endlessly nested paths. Limit URL length and depth per host, cap pages per host per cycle, detect repeating path patterns.
- Connect and read timeouts, a maximum page size, content-type checks (skip binaries unless wanted).
- Fetchers are stateless; a failed fetch returns to the frontier with backoff. Checkpoint the frontier so a crash doesn't restart the crawl.
- **DNS** is a hidden bottleneck: cache resolutions and use asynchronous resolvers.

#### Deep dive 4: freshness
Recrawl by observed change rate: news front pages hourly, static docs monthly. Use conditional GETs (`If-Modified-Since`, ETag) to skip unchanged pages cheaply.

#### Deep dive 5: distribution
Partition the frontier and fetchers **by host hash**, so all URLs for one host land on one crawler node. Politeness becomes a local decision, and DNS and robots caches stay warm. Links to other hosts are forwarded to their owning node.

> **From your work** — Two real hooks. Your emission-factor matching service is a search system: NER normalises free text, a bi-encoder retrieves candidates, a cross-encoder re-ranks, and per-category thresholds decide whether to accept, with a Voyager HNSW index for the GenAI fallback; match latency dropped from 8–13 ms to 2.3 ms. That's the "retrieve cheaply, rank precisely" structure every search system uses. And your ESG report pipeline includes a scraper that searches the NSE API and web search engines, then validates the PDFs it finds: a small, focused crawler where validation and dedup matter more than scale.

> **Remember this** — Autocomplete: prefix → top-K, precomputed offline, immutable snapshots swapped atomically, CDN + browser cache for short prefixes, client debounce, a small trending index. Crawler: priority front queues + per-host back queues with a next-fetch heap, Bloom filter for URLs, SimHash for content, trap limits, partition by host.

## Say it

> **30 seconds (autocomplete)** — Precompute, don't compute. An offline pipeline aggregates query logs with time decay and builds a prefix-to-top-K index, which serving nodes load as an immutable snapshot and swap atomically. A request is a single in-memory lookup. Short prefixes are cached at the CDN and in the browser, clients debounce, and a small streaming index adds trending terms within minutes.

> **30 seconds (crawler)** — A URL frontier with priority queues in front and per-host queues behind, where a heap enforces each host's next allowed fetch time. Stateless fetchers respect robots.txt, use a DNS cache and store raw pages in S3. Parsers extract links, normalise them and check a Bloom filter before adding them to the frontier; SimHash catches near-duplicate content. Partition everything by host hash, cap depth and pages per host to avoid traps, and recrawl by observed change rate.

## Practice

<details class="q"><summary>How would you update autocomplete when a big news event happens and people search a new term?</summary>

The hourly rebuild is too slow, so a streaming job counts queries over short windows and detects terms whose rate jumps relative to their baseline. Those go into a small trending index merged at request time (with a boost) and pass through the same safety filters. The next full rebuild absorbs them normally.
</details>

<details class="q"><summary>Why a Bloom filter for seen URLs, and what does a false positive cost?</summary>

There are billions of URLs; an exact hash set would need hundreds of GB of RAM. A Bloom filter answers "definitely not seen" or "probably seen" in a few GB. A false positive means we wrongly think a URL was seen and skip it, losing one page, which is acceptable for a crawler. It never causes a duplicate fetch (no false negatives).
</details>

<details class="q"><summary>How do you avoid overloading a small website even with thousands of fetchers?</summary>

All URLs for a host go to one back queue on one node (partitioned by host hash), and a heap stores the earliest next fetch time per host. Only one fetch per host is in flight at a time, respecting robots.txt Crawl-delay or a default of about one request a second, with adaptive slowdown when the site responds slowly or with 429/503.
</details>

<details class="q"><summary>How much memory does the prefix → top-K index need, and how would you shrink it?</summary>

Rough estimate: say 100M distinct queries worth keeping, average 20 characters, so up to ~2B prefixes before deduplication, but many prefixes are shared; a few hundred million unique prefixes × (10 suggestion IDs × 4–8 bytes) is tens of GB. Shrink it by pruning queries below a popularity threshold, capping prefix length at ~20 characters, storing suggestion IDs (into a separate string table) instead of strings, and dropping prefixes whose top-K equals their parent's. The result usually fits in memory on each serving node or across a handful of shards.
</details>

<details class="q"><summary>A crawler keeps fetching pages like /calendar?month=2391-04. What's happening and how do you stop it?</summary>

A spider trap: a page that generates links to infinitely many "valid" pages. Stop it with per-host limits (maximum pages per host per cycle, maximum URL depth and length), detection of repeating URL patterns where only a number changes, and lower priority for URLs that differ from already-fetched ones only by query parameters. Near-duplicate content detection (SimHash) also notices that the pages are essentially identical and deprioritises the pattern.
</details>

## Traps

- Autocomplete: walking the trie and sorting on every request, rebuilding in place on serving nodes, no client debounce.
- Crawler: one global FIFO queue (no politeness), unnormalised URLs, no trap limits, ignoring DNS cost.
