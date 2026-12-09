# Embeddings, vector search and RAG: retrieval that actually finds the right thing
<!-- day: 2 | short: Embeddings and RAG -->

Retrieval-augmented generation (RAG) is the most common LLM architecture in industry, and the one interviewers probe hardest: how documents are chunked and embedded, how vector indexes work, why pure vector search misses things, how re-ranking helps, how you keep the index fresh and tenant-safe, and how you measure whether retrieval is any good. You've built retrieval twice in different shapes, a matching cascade and a managed knowledge base, which gives you strong material here.

## Embeddings
- An **embedding model** maps text (or images) to a fixed-length vector (e.g. 384, 768, 1024 or 1536 dimensions) so that similar meanings land close together.
- **Similarity:** cosine similarity (angle between vectors) is the usual measure; with normalised vectors, cosine, dot product and Euclidean distance rank the same.
- **Bi-encoder:** query and documents are embedded **independently**, so document vectors can be precomputed and searched fast. This is what vector search uses.
- **Cross-encoder:** takes the query and one candidate **together** and outputs a relevance score. Much more accurate, much slower (one model call per pair), so it's used to **re-rank** a short list.
- Choosing a model: quality on your domain (test it), dimensions (memory and speed), max input length, language support, hosting (API like Titan or OpenAI embeddings vs a local sentence-transformers model), and cost at your volume.
- **Changing the embedding model means re-embedding everything**; vectors from different models aren't comparable. Store the model name and version with each vector.

> **From your work** — Your matching service uses exactly this split: a **bi-encoder** retrieves candidates cheaply from the whole emission-factor catalogue, a **cross-encoder** re-ranks the top-k precisely, and per-category thresholds decide whether to accept. Your Scope 3 analyser uses **all-MiniLM-L6-v2 (384 dimensions)** embeddings in pgvector as a cache. That's the textbook recall-then-precision pattern, in production.

## Vector indexes

| Index | How it works | Trade-offs |
|---|---|---|
| **Flat (exact)** | Compare the query with every vector | Perfect recall; fine up to ~100k vectors; slow beyond |
| **HNSW** | Multi-layer proximity graph; greedy search from coarse to fine layers | Excellent recall and speed; memory-hungry; slower inserts; the default choice |
| **IVF** | Cluster vectors (k-means); search only the nearest clusters | Less memory, faster builds; recall depends on clusters probed |
| **PQ / quantisation** | Compress vectors (product quantisation, int8, binary) | Big memory savings; some recall loss; often combined with IVF or HNSW |

- Approximate nearest neighbour (ANN) search trades a little recall for a lot of speed. Tune it: HNSW's `ef_search` (higher = better recall, slower), `M` and `ef_construction` at build time; IVF's `nprobe`.
- **Filtering** (tenant, document type, date) interacts badly with ANN: filtering after search can return too few results; databases differ in how well they pre-filter. Test filtered queries specifically.

### Where to store vectors

| Option | Good for | Watch out for |
|---|---|---|
| **pgvector** (Postgres) | Vectors next to relational data; transactions; joins and filters in SQL; up to millions of vectors | Memory for HNSW indexes; vacuum and index build times; tuning `ef_search` |
| **OpenSearch / Elasticsearch** | Hybrid search (BM25 + vectors) in one engine; existing search infrastructure | Cluster operations, cost |
| **Managed vector DBs** (Pinecone, Weaviate, Qdrant, Milvus) | Large scale, managed, rich filtering | Another system to sync and secure |
| **In-process libraries** (FAISS, Voyager, hnswlib) | Very low latency inside a service; read-mostly data | Memory per pod, rebuild on change, no persistence on its own |
| **Managed RAG** (Bedrock Knowledge Bases, Vertex AI Search) | Fast to stand up; ingestion, chunking and retrieval handled | Less control over chunking and ranking |

> **From your work** — You've used three of these: **pgvector** for GenAI embeddings and the Scope 3 cache, an in-process **Voyager HNSW** index for the matcher's GenAI fallback, and a **Bedrock Knowledge Base on OpenSearch Serverless** for the agents' RAG. You also cut the matcher's embedding store from about **955 MB to 270 MB** (dropping about 700 MB of redundant pgvector text and freeing memory before index rebuilds) and made rebuilds safe by publishing new rows only once their indexes existed, so live lookups fell back safely.

## The RAG pipeline

```flow
title: RAG: ingestion and query paths
src: Sources\n(docs, KPIs, DB) [store]
ch: Parse + chunk\n+ metadata [worker]
em: Embed chunks
ix: Vector + keyword\nindex [db]
q: User question [client]
r: Hybrid retrieve\n+ tenant filter
rr: Re-rank top-k
g: LLM answers\nwith citations [ext]
src -> ch
ch -> em
em -> ix
q -> r
ix -> r
r -> rr
rr -> g
```

### Ingestion
1. **Parse** documents to clean text with structure (headings, tables, page numbers). Bad parsing (merged columns, lost tables) ruins everything downstream.
2. **Chunk** them:
   - **Size:** typically a few hundred tokens, with some overlap; too small loses context, too large dilutes the embedding and wastes context window.
   - **Boundaries:** split on structure (sections, paragraphs, table rows) rather than fixed character counts.
   - **Context:** prepend the document title and section heading to each chunk ("contextual chunking"), so a chunk saying "it increased 12%" still knows what "it" is.
3. **Attach metadata:** tenant, document ID, type, date, access permissions, page. Used for filtering, citations and deletion.
4. **Embed and index**, storing the embedding model version.
5. **Keep it fresh:** incremental updates on change (events or CDC), deletes propagated (a deleted document must disappear from retrieval), and periodic full rebuilds when the chunking or model changes.

> **From your work** — Your agents' knowledge base is fed by a weekly **EventBridge** job (`kpi_generator`) that writes KPI **markdown** to an S3 bucket, which a **Bedrock Knowledge Base on OpenSearch Serverless** indexes. Generating clean markdown from structured data, instead of indexing raw tables, is a good ingestion choice: the chunks are readable, self-describing and easy to cite. The follow-up to be ready for: how stale can it be (up to a week) and how would you make it event-driven if that mattered.

### Query time
1. **Rewrite the query** if needed: resolve pronouns from the conversation, expand acronyms, split multi-part questions.
2. **Hybrid retrieval:** run vector search **and** keyword search (BM25), then merge (reciprocal rank fusion). Vectors catch paraphrases; keywords catch exact terms, IDs, product codes and rare names that embeddings blur.
3. **Filter** by tenant and permissions **inside** the retrieval query, never after generation.
4. **Re-rank** the top 20–100 with a cross-encoder or a re-ranking API, and keep the best 3–10.
5. **Generate** with instructions to answer only from the provided context, cite chunk IDs or pages, and say when the answer isn't there.

> **Rule of thumb** — Most RAG quality problems are retrieval problems. Before touching the prompt, check whether the right chunk was in the top-k. If it wasn't, fix parsing, chunking, hybrid search or re-ranking; if it was and the answer is still wrong, fix the prompt or the model.

## Evaluating retrieval and answers

| Layer | Metric | How |
|---|---|---|
| Retrieval | **Recall@k** (was a relevant chunk in the top k?), MRR, nDCG | A labelled set of questions → relevant chunk IDs |
| Answer | **Faithfulness** (claims supported by retrieved context), answer relevance, correctness vs a reference | LLM-as-judge with a rubric, spot-checked by humans |
| System | Latency, cost per query, "no answer" rate, user feedback | Production metrics |

- Build the evaluation set from **real user questions**, including ones that should return "not found".
- Run it on every change to chunking, embedding model, retrieval parameters or prompts, and compare.
- Frameworks (Ragas, TruLens, DeepEval) help, but a simple script over 100 labelled questions catches most regressions.

## Thresholds: when is a match good enough?
For matching and classification (not open-ended Q&A), retrieval ends in a decision: accept the top candidate or not.
- Similarity scores aren't probabilities, and their meaning varies **by category and model**. Calibrate thresholds per category on labelled examples, looking at the false matches just above the threshold.
- Below the threshold, fall back: a stronger model, an LLM, or human review.

> **From your work** — Impact-factor matching originally accepted matches at 0.85, and you measured wrong-taxonomy matches above it ("tumble dry" → "air dry" at 0.89, landfill → recycling at 0.91–0.93), which justified raising it to **0.95**. Site-specific matching uses **0.95 for the bi-encoder and 0.98 for the cross-encoder**, and below the thresholds the **GenAI path** (Voyager ANN over GenAI embeddings, then an LLM) takes over. Your Scope 3 cache reuses an earlier category only at **≥0.95 cosine similarity** and otherwise calls the LLM. Thresholds chosen from observed errors, per category, with a fallback: that's exactly what interviewers want to hear.

## Multi-tenant and security concerns
- **Tenant filter in the retrieval query** (metadata filter, separate index or namespace per tenant for strong isolation). Never retrieve across tenants and hope the prompt keeps them apart.
- **Document-level permissions** carried into chunk metadata and enforced at retrieval.
- **Deletion:** removing a document (or a customer) must remove its chunks; keep a mapping from source to chunk IDs.
- **Indirect prompt injection:** retrieved text can contain instructions; delimit it, tell the model it's data, and never let retrieved content trigger privileged tool calls without checks.

## Say it

> **30 seconds** — RAG has an ingestion path that parses, chunks on structure with context, attaches tenant and permission metadata, embeds and indexes; and a query path that does hybrid retrieval (vectors plus BM25) filtered by tenant, re-ranks with a cross-encoder, and generates an answer grounded in the retrieved chunks with citations. Bi-encoders give cheap recall, cross-encoders precise ranking. I measure recall@k separately from answer faithfulness, because most failures are retrieval failures.

> **2 minutes** — I've built retrieval in two shapes. In our matching service, free text is normalised, a bi-encoder retrieves candidates from the factor catalogue, a cross-encoder re-ranks the top-k, and per-category thresholds calibrated from real false matches decide whether to accept, with an ANN index over LLM embeddings and an LLM as fallback below the threshold. For our agents, a weekly job turns KPI data into markdown in S3 and a Bedrock Knowledge Base on OpenSearch Serverless indexes it. In general: parsing quality and chunking on structure matter most; I prepend headings to chunks and store tenant, permission and source metadata. Retrieval is hybrid, because embeddings blur exact identifiers, and filtered by tenant inside the query. A cross-encoder re-ranks before generation, and the prompt requires citations and allows "not found". For storage, pgvector is my default when vectors live next to relational data, OpenSearch when I need hybrid search at scale, and in-process HNSW for very low latency, where I learned to watch memory: we cut one index from 955 to 270 MB and made rebuilds safe for live lookups. And I evaluate with a labelled question set: recall@k for retrieval and faithfulness for answers, rerun on every change.

## Scenarios

<details class="q"><summary>Users say the assistant "can't find" a product by its code, but finds it by description. Why?</summary>

Embeddings capture meaning, not exact tokens; codes, IDs and rare names often embed poorly. Add keyword (BM25) search and fuse the results (hybrid retrieval), or route queries that look like identifiers to exact lookup. Also check the tokenizer/parsing kept codes intact in the chunks.
</details>

<details class="q"><summary>Answers are wrong even though the right document is in the index. How do you debug?</summary>

Check retrieval first: for failing questions, was the right chunk in the top-k? If not, look at parsing (was the table mangled?), chunking (was the answer split across chunks or buried in a huge one?), query rewriting, hybrid search and re-ranking. If it was retrieved, look at the prompt (is the model told to answer only from context?), context ordering and size (too many chunks dilute attention), and the model. Build a labelled set from these failures so fixes are measured.
</details>

<details class="q"><summary>pgvector or a dedicated vector database?</summary>

pgvector when vectors are tied to relational data you already have in Postgres, you need transactional consistency and SQL filters, and the scale is up to millions of vectors with HNSW fitting in memory. A dedicated or search-engine store when you need very large scale, hybrid search with strong BM25, advanced filtering performance, or independent scaling. Start with pgvector unless there's a reason not to; one fewer system to sync and secure.
</details>

<details class="q"><summary>How do you switch to a better embedding model without downtime?</summary>

Vectors from different models aren't comparable, so build a second index with the new model in the background (dual-write new documents to both), evaluate retrieval on the labelled set, then switch reads to the new index (feature flag or alias), keep the old one briefly for rollback, then delete it. Store the model version per vector so mixed states are detectable.
</details>

## Traps

- Fixed-size chunks that cut tables in half.
- Vector-only retrieval for ID-heavy queries.
- Tenant filtering after retrieval.
- Mixing vectors from different embedding models.
- Tuning prompts when retrieval is the problem.
- A single global similarity threshold.
- No evaluation set.
- Deleted documents still retrievable.
- HNSW memory not budgeted per pod.
