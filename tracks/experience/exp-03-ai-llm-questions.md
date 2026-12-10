# AI and LLM questions, answered with your work
<!-- day: 3 | short: AI and LLM answers -->

This module has two parts. **Part A** lays out each of your AI projects for deep-dive questions. **Part B** takes the most common AI and LLM engineering interview questions and gives an answer framed around what you actually built: the concept first, then your example, then the honest next step. Every fact here comes from your knowledge base; where something wasn't measured or built, the answer says so.

> **Rule of thumb** — For AI questions, interviewers listen for three things: do you **measure** (evals, thresholds, numbers), do you **guard** (verification, permissions, failure handling), and do you **control cost and latency**. Your stories have all three; make sure each answer touches at least one.

## Part A: your AI projects

### A1. Multi-agent sustainability assistant on Bedrock AgentCore

**One line**: "I built a multi-agent assistant on Amazon Bedrock AgentCore: a supervisor routes to ESG, GHG-analytics and LCA specialist agents, with Lambda tools, RAG over a Bedrock Knowledge Base, tenant isolation and confirm-before-write guardrails."

| Piece | What you built | Why |
|---|---|---|
| Supervisor + specialists (Strands SDK) | One runtime per agent | Independent scaling, deployment and IAM per agent |
| Tools | OpenAPI-described Lambdas: BRSR report planning and PDF generation, KPI insights, scope summaries | Typed, documented tools the model can call reliably |
| RAG | A weekly EventBridge job writes KPI markdown to S3, indexed by a Bedrock Knowledge Base on OpenSearch Serverless | Clean, citable chunks instead of raw tables |
| Tenant isolation | `auth_token` and `company_id` as session attributes the model never sees; tools call platform APIs with the caller's token | A prompt can't change whose data is accessed |
| Write safety | Writes require `confirmed_by_user`; process-chain rules in deterministic code; Bedrock guardrails | The model proposes, the user confirms, code enforces rules |
| Delivery | Backend calls `InvokeAgentRuntime` and streams SSE to the portal; everything in Terraform | Responsive UX; reproducible infrastructure |
| Cost | Prompt caching on the stable prefix + tool-output caps (150k → 40k characters) | **Up to 40% lower computed input cost per call** |
| Models | Claude Sonnet and Haiku, Amazon Nova | Per-task choice |

### A2. Emission-factor matching cascade

**One line**: "I built a matching service that maps free-text activity data to emission factors through NER, bi-encoder retrieval, cross-encoder re-ranking and an LLM fallback, with per-category confidence thresholds."

- **Pipeline**: per-category NER normalisation → bi-encoder retrieval (recall) → cross-encoder re-rank (precision) → calibrated per-category thresholds → GenAI fallback (Voyager HNSW over LLM embeddings, then an LLM). Providers pluggable between OpenAI and Bedrock behind one client interface.
- **Thresholds from evidence**: site-specific matching at 0.95 (bi-encoder) and 0.98 (cross-encoder); impact matching raised from 0.85 to 0.95 after measured wrong-taxonomy matches ("tumble dry" → "air dry" at 0.89; landfill → recycling at 0.91–0.93).
- **Training**: NER models fine-tuned on synthetic BIO-tagged data on SageMaker GPU instances; a cross-encoder entity-resolution model trained on GLEIF-labelled pairs; versioned publishing to S3; analysts curate training mappings that become new labels.
- **Performance**: match latency **8–13 ms → 2.3 ms**; location-resolver DB queries **5,553 → 11**; embedding store **955 MB → 270 MB**, with rebuilds made safe by publishing new rows only once their indexes exist.
- **Operations**: a regression-test launcher that starts a Kubernetes Job, Prometheus metrics, model versions synced from S3, hot reload of reference data.

### A3. LLM document pipelines (bill verification and ESG KPI extraction)

**One line**: "I built an LLM document-verification pipeline with Azure OpenAI vision that extracts usage from bills in PDF, image or spreadsheet form and checks it against user-submitted data, and a Bedrock pipeline that extracts benchmark KPIs from long sustainability reports with schema-guided output."

- A factory routes PDFs, images and spreadsheets to format-specific processors.
- Oversized PDFs: **compress with Ghostscript first, then split** into page ranges sized to the request limit; each chunk saved separately.
- Prompts specialised by category and plant country (bills) and by report type and section (ESG), stored in a `prompt_details` table, with `promptId` recorded on every result.
- ESG: a KPI JSON schema injected into the prompt, chunk-wise Bedrock calls, retry with a **forced PDF split** on failure, currency normalised in code.
- Bills: extracted values compared with the user's record; a **mismatch reason** stored.

### A4. Scope 3 spreadsheet analyser

**One line**: "I built an LLM pipeline on Bedrock Claude that turns arbitrary supplier spreadsheets into standardised Scope 3 data, with a pgvector embedding cache that skips the model for values seen before."

- SQS-driven worker; three narrow phases: **Column Finder** (column fusion with a low-confidence fallback) → **Categoriser** (batched, parallel) → **Template Generator**.
- all-MiniLM embeddings in pgvector: reuse an earlier category at **≥0.95 cosine similarity** and skip the LLM.
- Progress tracked in a state machine; scales on Kubernetes.

### A5. Smaller AI stories

| Story | Use it for |
|---|---|
| **Translation service**: Redis → DB → LLM resolvers; only misses go to the model in parallel batches of 20 with a timeout; results written back to every tier (no hit-rate figure exists, so don't quote one) | Caching and cost |
| **AI-agent engineering pipeline**: agents that write, review and deploy code; multiple coding agents integrated into the team's workflow | "How do you use AI tools in engineering?" |
| **Job-application orchestrator** (personal): parallel agents each driving its own Chrome profile through MCP tools, crash recovery, file-lock job claiming, and a resume renderer that **rejects any employer, title or number not in a verified fact bank** | Guardrails against fabrication; distributed work-claiming |

## Part B: common questions, answered with your work

<details class="q"><summary>Tell me about an LLM system you built end to end.</summary>

"The best example is a multi-agent sustainability assistant on Bedrock AgentCore. Users ask about their ESG, emissions and lifecycle data. A supervisor agent routes to specialist agents for ESG, GHG analytics and LCA, each in its own runtime so they deploy, scale and get IAM permissions independently. Tools are OpenAPI-described Lambdas, and a weekly job turns KPIs into markdown that a Bedrock Knowledge Base indexes for RAG. Two decisions I'd highlight: tenant identity travels as session attributes the model never sees, so tools call our APIs with the user's own token; and write actions need explicit user confirmation. For cost, prompt caching on the stable prefix plus capping tool outputs from 150k to 40k characters cut input cost per call by up to 40%. The backend streams responses to the UI over SSE, and the whole stack is in Terraform. Next, I'd add a routing and task-success evaluation set per agent."
</details>

<details class="q"><summary>How do you evaluate an LLM or ML feature?</summary>

"I start from the errors. On the matching service, impact matching accepted at 0.85 similarity, and when I looked at real matches above that, I found wrong taxonomies, like 'tumble dry' matched to 'air dry' at 0.89, so the threshold went to 0.95, per category. For anomaly detection I measured a missing-data heuristic on 1,395 flagged production groups before release and shipped the conservative version. The matcher also has a regression-test job on Kubernetes. Where I'd go further: a labelled evaluation set per extraction prompt, run automatically whenever a prompt row or model changes, with scores stored by prompt id, and an LLM judge only for criteria code can't check, calibrated against human labels."
</details>

<details class="q"><summary>How do you reduce hallucinations?</summary>

"Layers, strongest last. Constrain the output: our ESG extraction injects a KPI JSON schema, so the model returns a fixed key set. Ground it: retrieval for knowledge questions. Narrow the task: the Scope 3 analyser splits into three small phases with checkable outputs. And verify outside the model: the bill pipeline compares extracted values with the user's submitted record and stores a mismatch reason, and in my job-application tool the resume renderer rejects any employer, title or number not in a verified fact bank. Instructions alone help little; checks in code help most."
</details>

<details class="q"><summary>How did you reduce LLM cost?</summary>

"Three different levers. On the agent platform, prompt caching on the system prompt and tool definitions, plus capping tool outputs from 150k to 40k characters, cut computed input cost per call by up to 40%, because every loop iteration re-reads that context. In the translation service, Redis, then the database, then the LLM: only cache misses reach the model, and results are written back. In the Scope 3 analyser, an embedding cache reuses a category when a value is at least 0.95 cosine-similar to one seen before. And in matching, fine-tuned small models handle the high-volume path, with the LLM only for the hard tail."
</details>

<details class="q"><summary>Design a RAG system. What did you do and what would you change at scale?</summary>

"For the agents, a weekly EventBridge job generates KPI markdown from structured data into S3, and a Bedrock Knowledge Base on OpenSearch Serverless indexes it. Generating clean markdown rather than indexing raw tables gave readable, citable chunks. At larger scale I'd make ingestion event-driven through a queue so freshness is minutes, not a week; use hybrid search with BM25 for exact terms; add a cross-encoder re-ranker, which I've used in the matching service for exactly this recall-then-precision split; enforce tenant and permission filters inside the search; and measure retrieval recall and answer faithfulness separately."
</details>

<details class="q"><summary>Bi-encoder vs cross-encoder: when do you use each?</summary>

"A bi-encoder embeds the query and documents separately, so documents can be pre-embedded and searched quickly: cheap recall over the whole catalogue. A cross-encoder reads the query and one candidate together, much more accurate but too slow to run on everything. So in the matching service, the bi-encoder retrieves the top candidates from the emission-factor catalogue, the cross-encoder re-ranks them, and per-category thresholds decide whether to accept or fall back to the GenAI path."
</details>

<details class="q"><summary>How do you choose a similarity or confidence threshold?</summary>

"From observed errors, per category, never one global number. I looked at what was accepted near the old 0.85 threshold, found wrong-taxonomy matches up to about 0.93, and moved impact matching to 0.95. Site-specific matching uses 0.95 for the bi-encoder and 0.98 for the cross-encoder. Below the threshold, the request doesn't fail; it goes to a fallback path. The trade-off is explicit: higher thresholds mean fewer wrong matches and more fallback calls."
</details>

<details class="q"><summary>How do you keep a multi-tenant AI assistant from leaking data?</summary>

"Identity never goes through the model. On my platform, `company_id` and the auth token are session attributes the model can't see or change; tools call our platform APIs with the caller's token, so the APIs enforce authorisation as they would for any client. Write actions need `confirmed_by_user`, deterministic rules run in code, and Bedrock guardrails are on. For RAG at scale I'd add tenant and ACL filters inside the search itself, so nothing another tenant owns ever reaches the prompt."
</details>

<details class="q"><summary>Prompt, RAG or fine-tune?</summary>

"Prompt first, RAG for knowledge that changes or is private, fine-tuning for a narrow, high-volume task with a stable format where you have good labelled data. I've done all three. Prompts stored in a database for extraction; RAG via a Bedrock Knowledge Base for the agents; and fine-tuning for the matcher, where NER models trained on synthetic BIO-tagged data on SageMaker, plus a cross-encoder trained on GLEIF-labelled pairs, handle the high-volume path in milliseconds, which an LLM couldn't do at that cost and latency."
</details>

<details class="q"><summary>How do you handle long documents that exceed the model's limit?</summary>

"Compress before splitting, because fewer chunks means fewer calls. In the bill pipeline, oversized PDFs go through Ghostscript first, and only if they're still too big are they split into page ranges sized from the request limit. Each chunk is extracted and saved on its own, so one failure doesn't lose the rest, and for ESG reports a failed extraction is retried with a forced split. For very long reports, the next step would be section-targeted extraction: find the relevant sections first, then extract only from those."
</details>

<details class="q"><summary>How do you avoid vendor lock-in with LLM providers?</summary>

"A thin provider interface and prompts outside code. In the matching service, OpenAI and Bedrock implement one client interface, switched by a configuration flag; extraction prompts live in a database table. In the document pipelines, Azure OpenAI and Bedrock each sit behind their own utility class, which mattered when the company moved to AWS in 2026. What I'd add: per-tenant budgets and automatic fallback between providers when one is down."
</details>

<details class="q"><summary>Workflow or agent: how do you decide?</summary>

"If I can write the steps down, it's a workflow. The Scope 3 analyser is a fixed three-phase pipeline because the steps are always the same; that makes it cheaper, testable and easier to debug. The assistant is agentic because users ask open-ended questions across domains. Even there, the dangerous parts are deterministic: process-chain rules in code and writes gated on confirmation."
</details>

<details class="q"><summary>How do you run ML models in production safely?</summary>

"From the matcher: versioned model artefacts published to S3 and synced into the service, a regression-test job on Kubernetes before rollout, Prometheus metrics, and hot reload of reference data without a redeploy. When I rebuilt the embedding index, new rows were published only once their indexes existed, so lookups during a rebuild fell back safely, and memory was freed before rebuilding, part of taking the store from 955 MB to 270 MB."
</details>

<details class="q"><summary>How do you use AI coding tools without lowering quality?</summary>

"I built an AI-agent engineering pipeline that writes, reviews and deploys code, and integrated several coding agents into the team's workflow. The discipline that makes it work is the same as for any code: review every change, measure before shipping, and revert when the data disagrees. I've reverted my own changes when measurements showed the result wasn't better, for example the one-sided bound estimation in anomaly detection, which raised coverage but relied on a guess at timeline edges."
</details>

<details class="q"><summary>What would you do differently on your AI projects?</summary>

"Build evaluation in from day one. Prompts were versioned and every result carried its prompt id, but I'd add a labelled evaluation set per prompt and per agent route that runs on every change, so improvements are measured rather than judged by eye. I'd also make the knowledge-base ingestion event-driven instead of weekly, and add provider fallback and per-tenant cost budgets at the gateway level."
</details>

> **Remember this** —
> - Lead AI answers with the agent platform (architecture, tenant isolation, −40% input cost) or the matcher (cascade, thresholds from evidence, 8–13 → 2.3 ms).
> - Hallucinations: schema → grounding → decomposition → verification outside the model (mismatch reasons, fact bank).
> - Cost: prompt caching + tool caps; cache tiers; embedding cache; small models for the high-volume path.
> - Be honest about what's next: per-prompt eval sets, event-driven ingestion, provider fallback.
