# AI system design: a framework and three worked designs
<!-- day: 6 | short: AI system design -->

AI system design rounds look like normal system design with extra questions: how good does the output need to be, how will you measure it, where does the model sit, what does each request cost in tokens, and what happens when the model is wrong. This module gives you a framework that adds those questions to the usual one from the [system design track](#sd-01-interview-framework), then works through three designs that map directly onto systems you've built: long-document extraction, a multi-tenant assistant with RAG and agents, and a semantic matching service.

## The framework

| Step | Questions | Output |
|---|---|---|
| **1. Task and quality bar** | What exactly is produced? Who consumes it? What does a wrong answer cost vs no answer? | Precision vs recall priority; acceptable error rate; human review needs |
| **2. Approach** | Rules, classic ML, embeddings, LLM, agent, or a cascade? | The simplest approach that meets the bar, with escalation for hard cases |
| **3. Evaluation first** | How will we know it works? Labelled set? Metrics? | An evaluation plan before architecture |
| **4. Scale and estimates** | Requests per day, items per request, tokens per item, latency target, provider rate limits | Throughput in tokens per minute; sync vs async |
| **5. Architecture** | Ingestion, processing, storage, serving; where models run | Diagram with queues, caches, stores |
| **6. Deep dives** | Chunking, prompts, retrieval, thresholds, validation, fallbacks | Two or three components in depth |
| **7. Safety and tenancy** | Data isolation, injection, PII, confirmations | Guardrails as architecture |
| **8. Operations** | Monitoring, cost control, model and prompt versioning, rollout, feedback loop | How it improves after launch |

> **Rule of thumb** — Say the quality bar and the evaluation plan out loud early. Most candidates jump to "we'll use GPT with RAG"; seniors ask what "good" means and how they'll measure it.

### Estimating in tokens
- Tokens per item × items per day = daily tokens; divide by working hours to get tokens per minute and compare with the provider's rate limit for the chosen model.
- Latency ≈ time to first token + output tokens ÷ output speed; parallel chunks shorten wall-clock time but multiply concurrent load.
- Cost scales with tokens; compare cached vs uncached prefixes and small vs large models **relatively** ("most items go to the small model") rather than quoting prices, which change constantly.
- Example (assumptions stated aloud): 20,000 documents a day, 30 pages each, roughly 1,500 input tokens per page image or text page and 300 output tokens per page → about 900M input tokens and 180M output tokens a day. That's far too much for one synchronous path: it needs queues, parallel workers within rate limits, and a hard look at which pages actually need the model.

## Design 1: extracting structured data from long documents

**Prompt:** "Users upload utility bills, invoices and 300-page sustainability reports. Extract the key figures, verify them against what users entered, and make them available for reporting."

**Clarify:** document types and volumes; which fields; accuracy needed (wrong numbers feed regulatory reports, so precision matters and humans review uncertain cases); latency (minutes is fine: asynchronous); languages; data residency.

```flow
title: Document extraction pipeline
u: Upload API\n(presigned S3) [client]
s3: Raw documents [store]
q: Job queue [queue]
w: Extraction workers\n(rate-limited) [worker]
f: Processor factory\nPDF / image / sheet
llm: Vision LLM\n(schema output) [ext]
v: Validate, normalise,\ncompare with user data
db: Results + status\n+ prompt version [db]
r: Review UI [client]
u -> s3
u --> q : job
q --> w
s3 -> w
w -> f
f -> llm
llm -> v
v -> db
db -> r
```

**Deep dives:**
1. **Format routing:** a factory picks a processor per type. PDFs: try the text layer first for born-digital files (cheaper, exact), page images for scans and complex layouts. Spreadsheets: send headers, samples and distinct values, not every row.
2. **Size management:** compress large PDFs, then split into page ranges sized from the provider's request limit; for long reports, locate relevant sections first (table of contents, keyword or embedding search per KPI) so only those pages go to the model.
3. **Prompts and schema:** prompts per document type (and per category and country where formats differ), stored in a database with versions; a JSON schema for output; evidence per field (page, quoted text).
4. **Validation:** schema, units in an allowed set, plausible ranges, totals consistent; normalisation (units, currency, dates) in code; comparison with the user's submitted value with a stored **mismatch reason**.
5. **Failure handling:** each chunk saved separately; a failed chunk is retried with a smaller forced split; after bounded retries the item is marked failed with a reason for review. Never "success with nothing extracted".
6. **Throughput:** queue + workers with a concurrency limit derived from tokens-per-minute limits; backpressure via queue depth; autoscale on depth.
7. **Evaluation:** a labelled set per document type (fields with correct values); field-level precision and recall; run on every prompt or model change; track review-override rates in production.

> **From your work** — This is your bill-verification pipeline (factory for PDFs, images and spreadsheets; Ghostscript compression then splitting into page ranges sized to the request limit; Azure OpenAI vision; prompts by category and plant country; comparison with the submitted record and a stored mismatch reason) combined with your ESG benchmark extraction (prompts per report type in `prompt_details`, a KPI schema in the prompt, chunk-wise Bedrock calls, retry with a forced split, currency normalisation, `promptId` on every result). In the interview, add what you'd do next: a labelled evaluation set per document type and section-targeted extraction for very long reports.

## Design 2: a multi-tenant AI assistant with RAG and actions

**Prompt:** "Build an assistant inside our B2B SaaS that answers questions about each customer's data, explains metrics using our documentation, and can perform some actions (create reports, update records)."

**Clarify:** which questions (data lookups, explanations, analyses), which actions, tenants and roles, latency (streaming answers in seconds), languages, compliance (no cross-tenant leakage, audit of actions).

```flow
title: Multi-tenant assistant
ui: Web app (SSE) [client]
api: Backend\nauth, tenant, quotas
sup: Supervisor agent
sp: Specialist agents\n(domain prompts)
kb: Knowledge base\ndocs + KPI summaries [db]
tl: Tools: read APIs,\nreport generation [worker]
wr: Write APIs\n(confirm first) [ext]
obs: Traces, tokens,\ncost per tenant [worker]
ui -> api
api -> sup
sup -> sp
sp -> kb
sp -> tl
sp -> wr
api --> obs
```

**Deep dives:**
1. **Identity and isolation:** the backend authenticates the user and passes tenant and token to the agent runtime as **session state the model never sees**; every tool calls platform APIs with the **user's token**, so existing authorisation applies. Knowledge-base retrieval is filtered by tenant (or shared docs are tenant-agnostic). Caches are tenant-scoped.
2. **Routing:** a supervisor routes to specialists with focused prompts and small tool sets; simple questions answered by a small model.
3. **Retrieval:** product documentation plus generated per-tenant summaries (markdown created from structured data on a schedule or on change), indexed with hybrid search; citations in answers.
4. **Live data:** tools over existing APIs rather than letting the model query databases; numbers come from tools, not the model's memory; calculations in code.
5. **Actions:** read tools run freely; write tools show a preview and require a confirmation set by the UI; all actions audited with the user and the agent's reasoning summary.
6. **Latency:** stream via SSE; prompt caching for system prompts and tool definitions; cap tool outputs; parallel tool calls when independent.
7. **Cost and abuse:** per-tenant quotas and budgets; step and token limits per request; usage dashboards.
8. **Evaluation:** a task set per domain (questions with expected answers, actions with expected end states), adversarial cases (injection, cross-tenant requests), trajectory checks for confirm-before-write; LLM-as-judge for explanations; user feedback in production.

> **From your work** — This is your Bedrock AgentCore platform: a supervisor and ESG, GHG-analytics and LCA specialists on Strands, one runtime per agent, OpenAPI-described Lambda tools, a weekly KPI-markdown job feeding a Bedrock Knowledge Base on OpenSearch Serverless, session attributes for tenant identity, `confirmed_by_user` for writes, deterministic process-chain rules, SSE streaming through the backend, Terraform for everything, and prompt caching plus tool-output caps for up to 40% lower input cost per call.

## Design 3: semantic matching against a large catalogue

**Prompt:** "Customers upload millions of free-text line items ('diesel generator fuel, litres', 'cotton yarn 40s'). Map each to the right entry in a catalogue of several hundred thousand reference items, quickly and accurately."

**Clarify:** volume (batches of thousands, millions per day), latency (per batch: seconds to minutes), accuracy (a wrong match silently corrupts downstream numbers: precision first; unmatched items go to review), catalogue change rate, categories with different formats.

```flow
title: Matching cascade
in: Line items\n(batch API) [client]
c: Exact + cached\nmatches [cache]
n: Normalise\n(NER per category)
b: Bi-encoder\nretrieve top-k
x: Cross-encoder\nre-rank
t: Per-category\nthreshold
ok: Accept [db]
g: Fallback: ANN over\nLLM embeddings + LLM [ext]
h: Human review [client]
in -> c
c -> n : miss
n -> b
b -> x
x -> t
t -> ok : above
t -> g : below
g --> h : low confidence
```

**Deep dives:**
1. **Cascade economics:** cheap steps first. Exact and cached matches skip everything; the bi-encoder searches the whole catalogue in milliseconds; the cross-encoder only scores the top-k; the LLM only sees what falls below the thresholds.
2. **Normalisation:** NER extracts the material, fuel, unit and location from messy text so retrieval compares like with like.
3. **Thresholds:** per category, chosen from observed false matches; a middle band goes to the fallback; below that, human review. Store the score, model versions and path taken with each match for audit.
4. **Serving:** models and indexes loaded at startup; a batch endpoint; reference data loaded in bulk rather than per item; memory budgeted per pod; autoscaling on queue depth.
5. **Catalogue updates:** rebuild indexes in the background and swap atomically; during a rebuild, new rows become visible only once indexed; a cross-pod lock so only one pod rebuilds shared state.
6. **Feedback loop:** analysts' corrections become training pairs; periodic retraining of the encoders and NER with versioned artefacts and an offline evaluation gate; shadow comparison before switching.
7. **Monitoring:** match rate and fallback rate per category, score distributions, review overrides, latency, and the gap between offline and production accuracy.

> **From your work** — This is your emission-factor matcher: per-category NER, bi-encoder retrieval, cross-encoder re-ranking, per-category thresholds (0.95/0.98 for site-specific; impact matching raised from 0.85 to 0.95 after measured wrong-taxonomy matches), and a GenAI fallback through a Voyager HNSW index over LLM embeddings and an LLM, with providers swappable between OpenAI and Bedrock. You cut match latency from 8–13 ms to 2.3 ms, location-resolver queries from 5,553 to 11, and the embedding store from 955 to 270 MB, with safe rebuilds and a cross-pod advisory lock.

## Common follow-ups and strong answers

| Follow-up | Strong answer direction |
|---|---|
| "How do you know it's working?" | Evaluation set defined in step 3; offline metrics plus production signals (overrides, corrections, feedback) |
| "The model provider goes down" | Queue absorbs async work; fallback model or region; degrade interactive features clearly |
| "Costs are too high" | Cache, route to small models, shrink context, batch APIs, distil a small model for the high-volume path |
| "A customer sees another customer's data" | Identity outside the model, tenant-filtered retrieval and caches, tools with user tokens; this is an authorisation bug, not a prompt bug |
| "How do you handle new document types or categories?" | Prompts and thresholds as configuration per type; evaluation set extended first; staged rollout |
| "Why not fine-tune?" | Only when prompting and retrieval miss the quality, latency or cost target on the evaluation set; fine-tuned small models fit high-volume narrow tasks |

## Say it

> **30 seconds** — I run AI design like any system design, with three additions up front: what output quality is required and what a wrong answer costs, which approach is simplest (rules, trained models, embeddings, LLM, agent, or a cascade), and how we'll evaluate it. Then I estimate in tokens against rate limits, which usually pushes heavy work onto queues, and I design the cascade so cheap, precise steps handle most traffic and the LLM handles the tail, with validation in code and human review for uncertain cases.

> **2 minutes** — Take document extraction. I'd clarify document types, fields and the cost of errors; wrong figures end up in regulatory reports, so precision and reviewability matter more than speed. The flow is asynchronous: upload to S3, a job on a queue, workers that route by format, compress and split PDFs to fit request limits, and call a vision model with a versioned prompt and schema. Outputs are validated and normalised in code, compared with what the user entered, and stored with the prompt version and evidence; failures retry with smaller chunks and then go to review, never silently empty. Throughput is bounded by tokens per minute, so concurrency is set from the rate limit and the queue absorbs bursts. Quality is measured with a labelled set per document type, rerun on every prompt or model change, plus production override rates. I've built that pipeline twice, for bills on Azure OpenAI vision and for ESG reports on Bedrock, and the same thinking applied to our matching cascade and our agent platform: cheap and deterministic first, the model where it adds value, and the authorisation boundary outside the model.

## Scenarios

<details class="q"><summary>The interviewer asks you to design "ChatGPT for our internal docs" in 35 minutes. What do you cover?</summary>

Clarify users, document sources, permissions, freshness and the quality bar. Evaluation plan: a set of real questions with expected sources. Ingestion: connectors, parsing, structure-aware chunking with headings, permission metadata, embeddings and keyword index, incremental updates and deletions. Query: rewrite, hybrid retrieval filtered by the user's permissions, re-ranking, generation with citations and "not found". Streaming UI, conversation memory with trimming. Operations: tracing, cost per query, feedback, regression runs on changes. Security: permission filtering at retrieval, injection from documents treated as data.
</details>

<details class="q"><summary>How would you decide between an agent and a fixed pipeline for a new feature?</summary>

If the steps are known for every input (extract, classify, map), build a pipeline: cheaper, predictable, testable per step. If users ask open-ended questions needing different tools in different orders, use an agent with budgets and guardrails. Many products combine them: agents for conversation, pipelines as tools behind them.
</details>

<details class="q"><summary>Your design calls an LLM for every one of 5 million items a day. The interviewer frowns. What do you change?</summary>

Put a cascade in front: deduplicate and normalise inputs, exact and semantic caches, rules for obvious cases, a small trained model (possibly distilled from LLM labels) for confident cases, and the LLM only for the uncertain tail. Batch what remains asynchronously. Then re-estimate tokens: typically a small fraction of the original volume reaches the LLM.
</details>

## Traps

- Choosing the model before defining quality.
- No evaluation plan.
- Synchronous LLM calls for bulk work.
- Estimating in requests instead of tokens.
- Ignoring rate limits.
- Security via prompts.
- No human review path.
- Quoting prices instead of relative cost.
