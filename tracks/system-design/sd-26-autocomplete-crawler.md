# Design search autocomplete (typeahead) and a web crawler
<!-- day: 13 | short: Autocomplete and crawler -->

Two classic "search" designs. **Autocomplete** is about serving top suggestions for a prefix in under ~50 ms, built offline from query logs. **A web crawler** is about fetching billions of pages politely, without duplicates, and without getting trapped. **Patterns:** precomputation, scaling reads, batch pipelines, dedupe, queues and rate limiting.

## Part A: search autocomplete

### 1. Requirements
- As the user types, show the top 5–10 completions for the prefix, ranked by popularity (optionally personalised and fresh).
- p99 latency under ~50 ms end to end, because it fires on every keystroke.
- Scale: 10B searches/day; each search averages ~6 keystrokes → ~60B suggestion requests/day → ~700K/s average, over 1M/s peak.
- Suggestions can be minutes to hours stale; trending terms should appear within ~15 minutes.
- Filter offensive or unsafe suggestions.

### 2. Data structure: a trie with cached top-K
- A **trie** stores characters along paths; every node is a prefix.
- Naively, answering "top 5 for `sys`" means walking every descendant and sorting: far too slow.
- **Precompute top-K at every node:** each node stores its 5–10 best completions with scores. A lookup is then O(length of prefix): walk to the node and return its list.
- Memory grows (each node holds a list), so cap prefix length (e.g. 20 characters), store references instead of strings, and prune rare queries.
- Alternative that's easier to operate: a **key-value map from prefix to top-K list** (`"sys" → [...]`) in Redis or a custom in-memory store. It's simply the flattened trie, and shards nicely by prefix.

### 3. Architecture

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

### 4. The build pipeline (offline)
1. Search logs flow into a stream (Kafka).
2. An aggregation job counts queries per time window (hourly batch, plus a streaming job for trending terms), applying time decay so recent queries count more.
3. A builder generates prefix → top-K for all prefixes, applies filters (blocklists, safety), and writes an immutable snapshot.
4. Serving nodes load the new snapshot in the background and **swap atomically** (blue/green data). No in-place updates on the hot path.

### 5. Serving (online)
- Shard by prefix (first 1–2 characters, with hot prefixes like `a`, `s` split further) or replicate the whole index if it fits in memory (often it does after pruning).
- **Short prefixes are the hottest and the most cacheable:** cache 1–3 character results at the CDN and in the browser for minutes.
- Client side: **debounce** (wait ~100 ms after typing stops), cancel stale requests, and cache results per prefix in the session.
- Personalisation: merge the global list with the user's recent searches at request time (small, per-user data).

### 6. Freshness and trending
- A streaming job (Flink) computes counts over the last 15–60 minutes and flags terms whose rate jumped versus their baseline. Trending entries are merged into results from a small separate index, rather than rebuilding the whole trie.

## Part B: web crawler

### 1. Requirements
- Start from seed URLs; download pages; extract links; repeat. Store content for indexing.
- Scale: 1B pages per month → ~400 pages/s average; plan for ~1,000/s.
- **Politeness:** respect `robots.txt` and don't overload any single host.
- **Dedupe:** don't fetch the same URL twice in a cycle; detect duplicate content at different URLs.
- **Robustness:** survive spider traps, malformed HTML, slow servers.
- **Freshness:** recrawl pages based on how often they change.

### 2. Estimates
- Average page 500 KB with resources, ~100 KB HTML → 1B × 100 KB = 100 TB/month of HTML.
- URL frontier holds billions of URLs: it lives on disk with an in-memory front.

### 3. Architecture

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

### 4. The URL frontier: priority and politeness
- **Front queues (priority):** URLs are scored (page importance such as PageRank, change frequency, depth) and placed in priority queues.
- **Back queues (politeness):** each back queue holds URLs for **one host**; a heap records the earliest time each host may be fetched again (e.g. 1 request per second per host, or the robots `Crawl-delay`). A fetcher takes the host whose time has come, fetches one URL, and pushes the host back with its next allowed time.
- This guarantees we never hammer a single site even with thousands of fetcher threads.

### 5. Dedupe
- **URL dedup:** normalise URLs (lowercase host, strip fragments and tracking parameters, sort query params), then check a **Bloom filter** of seen URLs (billions of entries in a few GB; occasional false positives skip a page, which is acceptable). Backed by a durable store for exact checks if needed.
- **Content dedup:** hash page content (exact duplicates), and **SimHash/MinHash** for near-duplicates (same article with different ads), comparing fingerprints with a small Hamming distance.

### 6. Robustness and traps
- **Spider traps:** infinite calendars, session IDs in URLs, endlessly nested paths. Limit URL length and depth per host, cap pages per host per cycle, and detect repeating path patterns.
- Timeouts on connect and read, maximum page size, and content-type checks (skip binaries unless wanted).
- Fetchers are stateless workers; a failed fetch goes back to the frontier with backoff. Checkpoint the frontier so a crash doesn't restart the crawl.
- **DNS** is a hidden bottleneck: cache resolutions and use asynchronous resolvers.

### 7. Freshness
- Recrawl priority based on observed change rate: news front pages hourly, static docs monthly. Use conditional GETs (`If-Modified-Since`, ETag) to skip unchanged pages cheaply.

### 8. Distribution
- Partition the frontier and fetchers **by host hash**, so all URLs for a host land on one crawler node. Politeness then stays a local decision, and the DNS and robots caches stay warm.
- Discovered links for other hosts are forwarded to the owning node.

> **From your work** — Two real hooks. Your emission-factor matching service is a search system: NER normalises free text, a bi-encoder retrieves candidates, a cross-encoder re-ranks, and per-category thresholds decide whether to accept, with a Voyager HNSW index for the GenAI fallback; match latency dropped from 8–13 ms to 2.3 ms. That's the "retrieve cheaply, rank precisely" structure every search system uses. And your ESG report pipeline includes a scraper that searches the NSE API and web search engines, then validates the PDFs it finds: a small, focused crawler where validation and dedup matter more than scale.

## Say it

> **30 seconds (autocomplete)** — Precompute, don't compute. An offline pipeline aggregates query logs with time decay and builds a prefix-to-top-K index, which serving nodes load as an immutable snapshot and swap atomically. A request is a single in-memory lookup. Short prefixes are cached at the CDN and in the browser, clients debounce, and a small streaming index adds trending terms within minutes.

> **30 seconds (crawler)** — A URL frontier with priority queues in front and per-host queues behind, where a heap enforces each host's next allowed fetch time. Stateless fetchers respect robots.txt, use a DNS cache and store raw pages in S3. Parsers extract links, normalise them and check a Bloom filter before adding them to the frontier; SimHash catches near-duplicate content. Partition everything by host hash, cap depth and pages per host to avoid traps, and recrawl by observed change rate.

## Follow-up questions

<details class="q"><summary>How would you update autocomplete when a big news event happens and people search a new term?</summary>

The hourly rebuild is too slow, so a streaming job counts queries over short windows and detects terms whose rate jumps relative to their baseline. Those go into a small trending index merged at request time (with a boost) and pass through the same safety filters. The next full rebuild absorbs them normally.
</details>

<details class="q"><summary>Why a Bloom filter for seen URLs, and what does a false positive cost?</summary>

There are billions of URLs; an exact hash set would need hundreds of GB of RAM. A Bloom filter answers "definitely not seen" or "probably seen" in a few GB. A false positive means we wrongly think a URL was seen and skip it, losing one page, which is acceptable for a crawler. It never causes a duplicate fetch (no false negatives).
</details>

<details class="q"><summary>How do you avoid overloading a small website even with thousands of fetchers?</summary>

All URLs for a host go to one back queue on one node (partitioned by host hash), and a heap stores the earliest next fetch time per host. Only one fetch per host is in flight at a time, respecting robots.txt Crawl-delay or a default of about one request per second, with adaptive slowdown when the site responds slowly or with 429/503.
</details>

## Traps

- Autocomplete: walking the trie and sorting on every request, rebuilding in place on serving nodes, no client debounce.
- Crawler: one global FIFO queue (no politeness), unnormalised URLs, no trap limits, ignoring DNS cost.
