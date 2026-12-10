# Scalable RAG architecture: from a demo to millions of documents
<!-- day: 8 | short: Scalable RAG -->

A RAG demo takes an afternoon: split a PDF, embed the chunks, store them in a vector database, retrieve the top 5, send them to the model. Making it work for **millions of documents, thousands of tenants, constant updates and strict permissions**, while staying accurate, fast and affordable, is a real system design problem. This module builds it up step by step, using the same "grow it when something breaks" approach as [From one server to millions](#sd-00-zero-to-millions). The basics are in [Embeddings, vector search and RAG](#ai-03-embeddings-rag).

> **Story** — A company launches an internal "ask the docs" bot over 2,000 pages. Everyone loves it. Six months later it covers 4 million documents from Confluence, Google Drive, Jira and PDFs, for 30,000 employees. Answers get worse ("it can't find the policy I know exists"), some employees see snippets from HR documents they shouldn't access, the nightly re-index takes 14 hours, and the vector database bill is now the biggest line in the AI budget. Every one of these problems has a standard fix, and that's what this module is about.

## Version 1: the demo

```flow
title: Version 1: naive RAG
q: User question [client]
e: Embed the question
v: Vector DB: top 5 similar chunks
p: Prompt = instructions + chunks + question
l: LLM answer
q -> e
e -> v
v -> p
p -> l
```

What breaks as it grows:

| Problem | Why |
|---|---|
| Misses exact terms (product codes, names, error ids) | Pure vector search matches meaning, not exact tokens |
| Wrong chunk ranks first | Embedding similarity is a rough first pass |
| Chunks lack context ("it increased by 12%": what did?) | Naive fixed-size splitting cuts away headings and surrounding text |
| Users see documents they can't access | No permission filtering |
| Stale answers | Index rebuilt nightly, or never |
| Slow and expensive at scale | Huge index in memory, many chunks per prompt |
| Can't tell why answers are wrong | No evaluation or tracing |

## The two halves of a scalable RAG system

```flow
title: Scalable RAG: ingestion and query paths
s: Sources: Drive, Confluence, DB, PDFs [client]
c: Connectors + change events (CDC, webhooks)
qq: Ingestion queue
w: Workers: parse, clean, chunk, enrich [worker]
em: Embedding service (batched)
ix: Hybrid index: vectors + keywords + metadata/ACLs
u: User question [client]
qp: Query understanding: rewrite, filters
r: Hybrid retrieval → fusion
rr: Re-rank top 50 → top 5
g: LLM with citations
s -> c
c -> qq
qq -> w
w -> em
em -> ix
u -> qp
qp -> r
r -> ix
r -> rr
rr -> g
```

## The ingestion path (offline, but continuous)

### 1. Connectors and freshness

- Pull from each source with a connector; prefer **change events** (webhooks, change data capture, "modified since" polling) over full re-crawls.
- Put every document change on a **queue** (SQS, Kafka) so ingestion scales with workers, retries failed documents, and absorbs bulk uploads.
- Keep a **document registry**: id, source, version or content hash, ACLs, last indexed time. Skip unchanged documents by hash; delete chunks when a document is deleted (tombstones), or old content lingers.

### 2. Parsing and cleaning

The step most demos skip, and the one that most limits quality.
- Use layout-aware parsing for PDFs (tables, headings, columns), OCR for scans, and keep **tables as tables** (markdown or HTML), not flattened text.
- Strip boilerplate (navigation, footers, repeated disclaimers).
- Normalise to clean **markdown** with headings preserved.

> **From your work** — Your agents' knowledge base is fed by a weekly **EventBridge** job (`kpi_generator`) that writes KPI **markdown** to an S3 bucket, which a **Bedrock Knowledge Base on OpenSearch Serverless** indexes. Generating clean markdown from structured data, instead of indexing raw tables, is a good ingestion choice: the chunks are readable, self-describing and easy to cite. The follow-up to be ready for: how stale can it be (up to a week) and how would you make it event-driven if that mattered.

### 3. Chunking

| Strategy | How | Good for |
|---|---|---|
| Fixed size with overlap | e.g. 500 tokens, 50 overlap | Quick baseline |
| **Structure-aware** | Split on headings, sections, paragraphs, list items | Docs, wikis, manuals: the usual best default |
| Semantic | Split where the topic changes (embedding similarity drops) | Long unstructured text |
| **Parent–child** (small-to-big) | Index small chunks for precise matching; return their larger parent section to the LLM | Precision **and** context |
| Per-row / per-record | One chunk per FAQ entry, table row group, ticket | Structured content |

**Contextual enrichment**: prepend each chunk with its document title, section path and a one-sentence summary of where it sits ("From the 2025 Travel Policy, section 'International trips': …"). Anthropic's "contextual retrieval" write-up reported large drops in retrieval failures from doing this, especially combined with keyword search and re-ranking.

### 4. Metadata

Store with every chunk: tenant id, document id, source, **ACL groups**, document type, language, dates, version, section path. Metadata powers filtering, permissions, freshness and citations.

### 5. Embedding at scale

- **Batch** embedding calls; run them on workers off the queue; rate-limit against the provider.
- **Version the embedding model**: store which model produced each vector. Changing models means re-embedding everything into a **new index**, then switching reads over (blue-green), never mixing two models' vectors in one index.
- Cache embeddings by content hash, so unchanged chunks are never re-embedded.

## The index: storing and searching at scale

### Hybrid search

| Search | Strength | Weakness |
|---|---|---|
| **Vector (dense)** | Meaning: "time off" finds "leave policy" | Exact ids, rare names, codes |
| **Keyword (BM25 / sparse)** | Exact terms: "ERR-4012", "Project Falcon" | Synonyms and paraphrases |
| **Hybrid** | Both, merged with **reciprocal rank fusion** (RRF) or weighted scores | Slightly more infrastructure |

> **Rule of thumb** — Use hybrid search by default for enterprise content. Most real queries contain at least one exact term that pure vector search can miss.

### Vector index types

| Index | How | Trade-off |
|---|---|---|
| Flat (exact) | Compare with every vector | Perfect recall; fine up to ~100K vectors |
| **HNSW** | A multi-layer graph you walk toward the nearest neighbours | Fast and accurate; **memory-hungry** (vectors + graph in RAM) |
| IVF | Cluster vectors; search only the nearest clusters | Less memory; recall depends on how many clusters you probe |
| **Product quantisation (PQ)** / scalar or binary quantisation | Compress vectors (e.g. 32-bit → 8-bit or 1-bit) | 4–32× less memory; small recall loss, often fixed by re-scoring top results with full vectors |
| DiskANN-style | Graph index on SSD | Billions of vectors without all of them in RAM |

**Memory math**: 10 million chunks × 1,024 dimensions × 4 bytes ≈ **41 GB** of raw vectors, before the HNSW graph. Quantising to 8 bits makes it about 10 GB; smaller embedding dimensions (many models support shortening, e.g. 1,024 → 256) shrink it further.

> **From your work** — You've used three of these: **pgvector** for GenAI embeddings and the Scope 3 cache, an in-process **Voyager HNSW** index for the matcher's GenAI fallback, and a **Bedrock Knowledge Base on OpenSearch Serverless** for the agents' RAG. You also cut the matcher's embedding store from about **955 MB to 270 MB** (dropping about 700 MB of redundant pgvector text and freeing memory before index rebuilds) and made rebuilds safe by publishing new rows only once their indexes existed, so live lookups fell back safely.

### Scaling the index

| Need | Approach |
|---|---|
| More data than one node | **Shard** the index (by tenant, or by hash); query shards in parallel and merge |
| More queries | **Replicas** of each shard |
| Many tenants | Small tenants share a collection with a **mandatory tenant filter**; large tenants get their own namespace or index |
| Hot and cold data | Recent or popular content in fast memory indexes; archives in cheaper, disk-based tiers |
| Filtering | Use the engine's **filtered search** (pre-filter or filter during the graph walk), not "retrieve top 5 then filter", which can return nothing |

Where to store vectors: **pgvector** (simple, transactional, good to tens of millions with care), **OpenSearch / Elasticsearch** (hybrid search and filters in one place), dedicated vector databases (**Pinecone, Weaviate, Qdrant, Milvus**) for very large or vector-heavy workloads, or managed services (Bedrock Knowledge Bases, Vertex AI Search, Azure AI Search).

## The query path

### 1. Query understanding

- **Rewrite** conversational follow-ups into standalone queries ("what about for interns?" → "travel policy for interns").
- Extract **filters** from the question (year, department, product) into metadata filters.
- For complex questions, **decompose** into sub-queries and retrieve for each.
- Optional: HyDE (generate a hypothetical answer and search with its embedding) for short or vague queries.
- Route: does this need retrieval at all, and from which index?

### 2. Retrieve, fuse, filter

Retrieve wide (top 50–100) from vector and keyword search, merge with RRF, and apply **permission and tenant filters inside the search**.

### 3. Re-rank

A **cross-encoder re-ranker** reads the query and each candidate together and scores relevance much more precisely than embeddings. Re-rank the top 50 down to the top 3–8. It adds tens of milliseconds and usually gives the largest single quality gain after hybrid search.

> **From your work** — Your matching service uses exactly this split: a **bi-encoder** retrieves candidates cheaply from the whole emission-factor catalogue, a **cross-encoder** re-ranks the top-k precisely, and per-category thresholds decide whether to accept. Your Scope 3 analyser uses **all-MiniLM-L6-v2 (384 dimensions)** embeddings in pgvector as a cache. That's the textbook recall-then-precision pattern, in production.

### 4. Generate with citations

- Put the best chunks first, each with an id and source.
- Instruct the model to answer **only** from them, cite chunk ids per claim, and say when the answer isn't there.
- Validate citations (each cited id must be in the provided set) and render them as links.

## Security: permissions are not optional

> **Trap** — "Retrieve, then let the LLM decide what the user may see" leaks data. The model can't be trusted to withhold text that's in its prompt. Filter **before** retrieval results reach the prompt.

- Store **ACLs** (users and groups) on every chunk; sync them from the source as permissions change.
- At query time, resolve the user's groups and apply them as a **mandatory filter** in the search query.
- Tenant isolation: a tenant id filter on every query, or separate indexes for strict isolation.
- Treat retrieved text as **untrusted** (indirect prompt injection): it's data, not instructions.

## Freshness, consistency and cost

| Concern | Approach |
|---|---|
| Freshness | Event-driven updates through the queue; minutes rather than a nightly batch for important sources |
| Deletes | Tombstone and remove chunks promptly (also a legal requirement for some data) |
| Re-index without downtime | Build a new index version, backfill, compare on the eval set, switch an alias, keep the old one for rollback |
| Cost | Quantised vectors, shorter embeddings, tiered storage, caching frequent query results, fewer chunks per prompt, a small model for query rewriting |
| Latency budget | e.g. rewrite 150 ms + hybrid search 80 ms + re-rank 60 ms + LLM TTFT 400 ms; stream the answer |

## Evaluating and operating it

- Separate metrics: **retrieval** (recall@k, MRR on a labelled query set) and **generation** (faithfulness, answer relevance, citation accuracy). See [Evaluation](#ai-10-evaluation).
- Trace every query: rewritten query, filters, retrieved ids and scores, re-rank scores, final prompt size, answer, latency per stage.
- Watch "no good results" rates and low re-rank scores as signals of content gaps.
- Collect feedback (thumbs, "this didn't answer my question") and feed failures into the eval set.

## Beyond basic RAG

| Variant | When |
|---|---|
| **Agentic RAG** | The model decides when and what to search, possibly in several rounds; for multi-hop or exploratory questions (slower, needs step limits) |
| **GraphRAG** / knowledge graphs | Questions about relationships across many documents ("which suppliers are linked to these incidents?") or whole-corpus summaries |
| **Text-to-SQL alongside RAG** | Numeric or aggregate questions over structured data: query the database instead of retrieving text |
| Long-context instead of RAG | Small, fixed corpora that fit in the window; simpler but more expensive per query and weaker on very large inputs |

> **In the wild** — Anthropic's "Contextual Retrieval" write-up (2024) reported that adding a short, model-generated context to each chunk before embedding, combined with BM25 keyword search and re-ranking, substantially reduced the rate of failed retrievals compared with plain embeddings. It's a good concrete example to quote for "how did you improve retrieval quality?".

## Bad, good, great: "design RAG over 10 million documents for 500 enterprise customers"

> **Bad** — "Embed everything into one vector database and retrieve the top 5."

> **Good** — Event-driven ingestion through a queue, structure-aware chunking with metadata, hybrid search, a cross-encoder re-ranker, tenant filters on every query, and citations.

> **Great** — The good answer, plus: document-level ACLs synced from sources and enforced as search filters; small tenants pooled with mandatory tenant filters and large ones on dedicated index shards; quantised vectors and versioned embedding models with blue-green re-indexing; contextual chunk enrichment and parent-child retrieval; query rewriting and decomposition; per-stage latency budgets and streaming; and a retrieval and faithfulness eval set per customer segment run on every pipeline change, with traces for debugging and feedback feeding new test cases.

> **Remember this** —
> - Ingestion: connectors + change events → queue → parse to clean markdown → structure-aware chunks + context + metadata/ACLs → batched, versioned embeddings.
> - Index: hybrid (vector + BM25, fused with RRF); HNSW or quantised/IVF/disk indexes; shard by tenant or hash, replicas for QPS.
> - Query: rewrite → filtered hybrid retrieval (wide) → cross-encoder re-rank (narrow) → answer with citations.
> - Permissions are enforced in the search, never by the LLM.
> - Re-index with a new version and an alias switch; evaluate retrieval and generation separately.

> **30 seconds** — "I split it into ingestion and query. Ingestion is event-driven through a queue: parse documents into clean markdown, chunk by structure with the document title and section added for context, attach metadata and permissions, and embed in batches with a versioned model. The index is hybrid, vector plus BM25, sharded by tenant with filters for permissions. At query time I rewrite the question, retrieve wide, re-rank with a cross-encoder down to a few chunks, and generate with citations. I measure retrieval recall and answer faithfulness separately and re-index blue-green when the embedding model changes."

## Practice

<details class="q"><summary>Users search for "ERR-4012" and get unrelated results. Why, and how do you fix it?</summary>

Dense embeddings capture meaning and often treat rare codes poorly, so the nearest vectors are about errors in general. Add keyword search (BM25) and merge results with reciprocal rank fusion, so exact tokens match strongly. Exact-match metadata fields for ids help too.
</details>

<details class="q"><summary>Filtering by permission after retrieving the top 10 sometimes returns zero results. What's wrong?</summary>

Post-filtering: the top 10 overall may all be documents the user can't see, so filtering leaves nothing even though relevant permitted documents exist further down. Filter during the search (pre-filtering or filtered HNSW traversal in the engine) so the top k is computed only over permitted chunks, or over-fetch heavily as a fallback.
</details>

<details class="q"><summary>You want to switch to a better embedding model. How do you do it safely?</summary>

Create a new index, re-embed all chunks with the new model (batched, from the stored clean text), and run both indexes' retrieval on the eval set. If the new one wins, switch an alias or config flag to send queries (embedded with the new model) to the new index, keep the old index for rollback, then delete it. Never mix vectors from two models in one index; their spaces aren't comparable.
</details>

<details class="q"><summary>How do you size memory for 50 million chunks?</summary>

Raw vectors: 50M × dimensions × bytes. At 768 dimensions and 4-byte floats, that's about 154 GB, plus the HNSW graph (often another 10–30%). Options: 8-bit quantisation (~38 GB), shorter embeddings, product quantisation with re-scoring, sharding across nodes, or disk-based indexes. Then add replicas for query throughput.
</details>

<details class="q"><summary>A question needs facts from three different documents. Plain RAG answers badly. What do you try?</summary>

Query decomposition (split into sub-questions and retrieve for each), or agentic retrieval where the model searches iteratively with a step limit. If the questions are about relationships between entities across many documents, consider extracting a knowledge graph. Evaluate on a set of multi-hop questions specifically, since single-hop metrics won't show the improvement.
</details>

## Traps

- Pure vector search for enterprise content with codes and names.
- Letting the LLM enforce permissions.
- Fixed-size chunks that cut tables and lose headings.
- Mixing embedding models in one index.
- Nightly full re-index of everything.
- Top-20 chunks in every prompt "to be safe".
- No retrieval metrics, only end-to-end impressions.

## Learn more

- [Embeddings, vector search and RAG](#ai-03-embeddings-rag), [AI system design](#ai-07-ai-system-design), [Evaluation](#ai-10-evaluation), [SQL vs NoSQL and sharding](#sd-33-data-decisions).
- Anthropic, "Introducing Contextual Retrieval"; the documentation of pgvector, OpenSearch k-NN and your chosen vector database on filtering and quantisation.
