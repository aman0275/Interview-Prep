# AI and LLM question bank, story map and mock round
<!-- day: 6 | short: Question bank and mock -->

Use this module for rapid revision and mock rounds. The questions are grouped by topic and link back to the module that covers each in depth. Answer out loud before opening each one. The story map at the end tells you which of your projects answers which kind of question, so you reach for real experience rather than generic theory.

## Fundamentals

<details class="q"><summary>Explain how an LLM generates text in under a minute.</summary>

Text is split into tokens; each token becomes a vector; stacked transformer layers use self-attention so each position combines information from earlier positions; the last layer gives a probability distribution over the next token; one is sampled, appended, and the loop repeats. Instruction and preference tuning make the continuation behave like an assistant. See [LLM fundamentals](#ai-01-llm-fundamentals).
</details>

<details class="q"><summary>What are prefill and decode, and why should a backend engineer care?</summary>

Prefill processes the whole prompt in parallel and builds the KV cache, which sets time to first token; decode emits output tokens one at a time. So long prompts raise TTFT and input cost, and long outputs raise total latency. That's why you stream, cap output, cache stable prefixes and keep context lean.
</details>

<details class="q"><summary>Why does temperature 0 not guarantee identical outputs?</summary>

GPU floating-point operations aren't strictly associative, requests are batched with others, and providers update models. Pin versions, constrain output formats, cache results by input when repeatability matters, and store outputs with their model and prompt versions.
</details>

<details class="q"><summary>Why do models hallucinate and what reduces it most?</summary>

They generate plausible continuations, not verified facts. Most effective: grounding with retrieved sources or tool results, constrained outputs with citations, and verification against trusted data in code. Smaller, specific tasks also help. Instructions alone help little.
</details>

<details class="q"><summary>Prompting, RAG, tools or fine-tuning: how do you choose?</summary>

Prompting first, with an evaluation set. RAG for knowledge the model lacks (private, fresh, large). Tools for live data, exact computation and actions. Fine-tuning for narrow, high-volume tasks needing consistent format, lower latency or cost, once prompting is proven insufficient; not for adding facts.
</details>

## Prompting and structured output

<details class="q"><summary>How do you make LLM output reliably machine-readable?</summary>

Schema-constrained output or a forced tool call, then validation in code (schema and business rules), one repair retry with the error, bounded retries with smaller inputs, and a recorded failure with a reason after that. Normalise units and formats in code. See [prompting](#ai-02-prompting-tools).
</details>

<details class="q"><summary>How do you manage prompts in production?</summary>

Store them outside code with versions, record the prompt version on every output, test changes against an evaluation set, roll out gradually, and keep the old version for rollback. Stable content first for prompt caching; delimit inserted data.
</details>

<details class="q"><summary>What makes a good tool definition for function calling?</summary>

A clear name and description of what it does and when to use it, narrow typed arguments (enums, IDs), argument validation and authorisation in code with the user's credentials, compact results, explicit side effects with confirmation for writes, and errors returned as actionable messages.
</details>

<details class="q"><summary>How do you process a spreadsheet with 100,000 rows using an LLM?</summary>

Send structure, not rows: headers, samples and distinct values. Let the model propose a column mapping and categorise distinct values in parallel batches with a cache in front; apply mappings to every row in code; validate against allowed values; send low-confidence cases to review.
</details>

## Retrieval and RAG

<details class="q"><summary>Bi-encoder vs cross-encoder?</summary>

A bi-encoder embeds query and documents separately, so documents are precomputed and searched fast: good for recall over large sets. A cross-encoder scores a query and candidate together: more accurate, much slower, so it re-ranks the top-k. See [RAG](#ai-03-embeddings-rag).
</details>

<details class="q"><summary>How does HNSW work and what do you tune?</summary>

It builds a layered proximity graph; search starts on a sparse top layer and greedily descends to denser layers near the query. Tune `M` and `ef_construction` at build time (graph quality, memory, build time) and `ef_search` at query time (recall vs latency). It's memory-hungry.
</details>

<details class="q"><summary>Why use hybrid search?</summary>

Embeddings capture meaning but blur exact tokens like IDs, codes and rare names; BM25 catches those. Fusing both (e.g. reciprocal rank fusion) gives better recall than either alone.
</details>

<details class="q"><summary>Your RAG answers are poor. What do you check first?</summary>

Retrieval: was the relevant chunk in the top-k for failing questions? If not, fix parsing, chunking, hybrid search, filters or re-ranking. Only if retrieval is good do you change the prompt or model. Measure with recall@k and faithfulness on a labelled set.
</details>

<details class="q"><summary>How do you keep a RAG index correct over time?</summary>

Incremental updates on change, deletions propagated via source-to-chunk mappings, re-indexing when chunking or embedding models change (build a new index, evaluate, switch), and model versions stored with vectors. Know and state the freshness lag.
</details>

## Agents

<details class="q"><summary>What's the difference between a workflow and an agent?</summary>

In a workflow, your code fixes the sequence of LLM steps; in an agent, the model decides which tools to call and when it's done. Workflows are cheaper and predictable; agents handle open-ended tasks. Use the simplest that works. See [agents](#ai-04-agents).
</details>

<details class="q"><summary>Why a supervisor with specialist agents?</summary>

Each specialist sees a focused prompt and a small tool set, which improves tool selection, allows different models per domain, and lets domains deploy and scale independently. The cost is extra calls, latency and context lost at handoffs.
</details>

<details class="q"><summary>How do you stop an agent leaking another tenant's data?</summary>

Tenant identity comes from the authenticated session and is never visible to or settable by the model; tools call APIs with the user's own token so the platform enforces authorisation; retrieval and caches are tenant-filtered. The prompt isn't the security boundary.
</details>

<details class="q"><summary>How do you prevent an agent from taking harmful actions?</summary>

Least-privilege tools, read vs write separation, previews and explicit user confirmation for writes (a flag set by the UI, not the model), deterministic business rules in code, step and cost budgets, and audit logs. Treat untrusted content as data that can't trigger privileged actions alone.
</details>

<details class="q"><summary>What is MCP?</summary>

The Model Context Protocol: a standard way for agent hosts (clients) to discover and call tools, resources and prompts exposed by MCP servers over stdio or HTTP. It makes integrations reusable across agents; each server still needs vetting and scoped credentials, and its outputs are untrusted input.
</details>

<details class="q"><summary>How do you evaluate an agent?</summary>

Outcome-based task sets (correct answer or end state), trajectory checks for critical behaviours (confirm before write), adversarial cases, LLM-as-judge with rubrics for open text, plus tracing in production for steps, tokens, latency and cost per task.
</details>

## Production

<details class="q"><summary>How do you handle provider rate limits?</summary>

Client-side token-bucket limiting on tokens per minute, retries with exponential backoff and jitter honouring Retry-After, queues for bulk work with concurrency derived from limits, quota increases before launches, and a fallback model or region. See [production](#ai-05-llm-production).
</details>

<details class="q"><summary>Name five ways to cut LLM cost without hurting quality.</summary>

Don't call the model (exact caches, rules); semantic caching with a strict threshold for repetitive inputs; prompt caching for stable prefixes; smaller context (fewer chunks, capped tool outputs, trimmed history); routing to smaller models with escalation; batch APIs for non-urgent work; distilling a small model for high-volume tasks.
</details>

<details class="q"><summary>What is prompt injection and how do you defend against it?</summary>

Instructions in user input or in content the model reads (documents, web pages, tool results) that try to override its behaviour. There's no complete in-model fix; defend architecturally: least-privilege tools with user credentials, identity outside the model, confirmation for consequential actions, delimiting untrusted content, output validation, and detection as an extra layer.
</details>

<details class="q"><summary>What do you log for each LLM call?</summary>

Model and version, prompt ID and version, input, output and cached token counts, TTFT and total latency, cost, cache hit, retries, validation outcome, tenant and request IDs, and trace context. Prompts and outputs only with redaction, access control and retention limits.
</details>

<details class="q"><summary>How do you upgrade to a new model version safely?</summary>

Treat it as a migration: run the evaluation set on both, compare quality, latency, output length and cost; fix prompt regressions; roll out by canary or tenant; keep the old version for rollback; record model versions on outputs.
</details>

## ML systems

<details class="q"><summary>How do you choose a classification threshold?</summary>

From the business cost of each error type and observed errors on real data, per category, using precision-recall curves. Often a three-way decision: accept, fallback or review, reject. See [ML systems](#ai-06-ml-systems).
</details>

<details class="q"><summary>What is data leakage and how do you avoid it?</summary>

Information from the test set or the future influencing training or prediction, which inflates offline scores. Split by entity or time, deduplicate across splits, and in forecasting use only data strictly before the predicted period.
</details>

<details class="q"><summary>How do you serve a model with low latency?</summary>

Load models and indexes once at startup; readiness waits for loading; batch endpoints; vectorised inference; bulk-loaded reference data; right-sized workers for CPU-bound inference; memory budgets; atomic hot reloads; autoscaling on leading signals.
</details>

<details class="q"><summary>How do you detect that a model has degraded?</summary>

Monitor input drift (distributions, unknown rates), prediction drift (score and decision distributions per category), outcome feedback (corrections, overrides) and operational metrics. Concept drift only shows through outcomes, so build feedback into the product.
</details>

<details class="q"><summary>What mistakes do people make with time-series anomaly detection?</summary>

Using future data, treating missing values as zero, forcing seasonality on short series, letting one-off spikes poison the history, unexplained flags, and losing analysts' decisions on recompute. Also claiming accuracy metrics without backtesting.
</details>

## Story map: which project answers which question

| Question type | Your best story | Key points |
|---|---|---|
| "Tell me about an LLM system you built" | Multi-agent platform on Bedrock AgentCore | Supervisor + specialists, Lambda tools, RAG, tenant isolation via session attributes, confirm-before-write, Terraform |
| "How did you reduce LLM cost?" | Prompt caching + tool-output caps; translation cache tiers; Scope 3 embedding cache | Up to −40% computed input cost per call; Redis → DB → LLM with write-back; ≥0.95 reuse |
| "Structured extraction / document AI" | Bill verification (Azure OpenAI vision) + ESG KPI extraction (Bedrock) | Factory, compress-then-split, schema prompts in DB with `promptId`, forced-split retry, mismatch reasons |
| "Search / retrieval / embeddings" | Emission-factor matching cascade | NER → bi-encoder → cross-encoder → per-category thresholds → GenAI fallback; 8–13 → 2.3 ms |
| "Choosing thresholds / precision vs recall" | Impact matching 0.85 → 0.95 | Measured wrong-taxonomy matches above 0.85 |
| "Training models" | NER on SageMaker with synthetic BIO data; ER cross-encoder on GLEIF pairs | Versioned S3 artefacts; analyst-curated labels |
| "Memory / performance of ML services" | Embedding store 955 → 270 MB; resolver 5,553 → 11 queries | Safe rebuilds, publish only indexed rows |
| "Forecasting / anomaly detection" | Prophet service + anomaly detection | No look-ahead, NaN not zero, seasonality ≥24 months, streak logic, idempotent recompute, 1,395 groups, conservative release |
| "LLM pipeline design" | Scope 3 spreadsheet analyser | SQS worker, three phases, state machine, embedding cache |
| "Guardrails against fabrication" | Job-application orchestrator's fact-bank check | Rejects any employer, title or number not in a verified fact bank |
| "Working with AI coding tools" | AI-agent engineering pipeline | Agents that write, review and deploy code; how you reviewed and measured before shipping |
| "A failure you learned from" | Silent data loss (failures turned into an empty list) | Applies to every LLM step: failures must carry a reason |

## Mock round (45 minutes)
1. **10 min:** "Walk me through the most complex AI system you've built." Use the agent platform or the matching cascade; cover the problem, architecture, two hard decisions and one result.
2. **25 min design:** pick one: (a) document extraction for 20,000 long PDFs a day; (b) a multi-tenant support assistant with actions; (c) matching millions of free-text items to a catalogue. Follow the [framework](#ai-07-ai-system-design): quality bar, approach, evaluation, token estimates, architecture, deep dives, safety, operations.
3. **10 min rapid fire:** ten questions from this page, chosen at random.

## Self-score

| Area | 1 (shaky) – 5 (could teach it) | Weakest point to revisit |
|---|---|---|
| Tokens, inference, sampling | | |
| Prompting and structured output | | |
| Tool calling and MCP | | |
| Embeddings, vector indexes | | |
| RAG pipeline and evaluation | | |
| Agents and guardrails | | |
| Reliability, cost, latency in production | | |
| Prompt injection and data protection | | |
| ML lifecycle, thresholds, serving | | |
| Forecasting and anomaly detection | | |
| AI system design framework | | |
