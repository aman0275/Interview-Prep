# AI project architecture and implementation, end to end
<!-- day: 9 | short: AI project architecture -->

"Walk me through an AI system you built, end to end" is the question that ties everything together. Interviewers want to see that you think about an AI feature as a **product and a system**, not a prompt: how you framed the problem, measured success, structured the architecture, handled failures, controlled cost and kept improving it. This module gives you a reference architecture, a project lifecycle, and a template for telling your own project's story.

> **Story** — Two teams are asked to "use AI to process supplier invoices". The first writes a clever prompt, wires it into the upload endpoint, and demos it in a week. In production, uploads time out on 80-page PDFs, a provider outage stops all invoicing, nobody can tell which prompt version produced a wrong total, and the monthly bill surprises everyone. The second team takes three weeks: a queue and workers for long documents, a provider abstraction with a fallback, prompts versioned in a database, schema validation and total checks in code, an evaluation set of 200 real invoices, and cost per document on a dashboard. Same model, same prompt quality. Only the second one is a **system**.

## The project lifecycle

| Phase | Key question | Output |
|---|---|---|
| 1. **Frame the problem** | What decision or task gets better, for whom? Does it need an LLM at all? | A one-line goal and a non-AI baseline (rules, search, a form) |
| 2. **Define success** | How will we know it works? What error is acceptable, and what does a mistake cost? | Target metrics: accuracy per field, task success, latency, cost per task |
| 3. **Collect data** | What real inputs exist? Who labels? | 50–200 labelled examples to start the eval set |
| 4. **Prototype and baseline** | What's the simplest approach that might work? | A prompt or small pipeline, scored on the eval set |
| 5. **Design for production** | What happens at 100× volume, with bad inputs and outages? | Architecture: sync vs async, retrieval, tools, guardrails, fallbacks |
| 6. **Roll out safely** | How do we limit damage if it's wrong? | Shadow mode, human review, feature flags, gradual rollout |
| 7. **Operate and improve** | Is it still working? What fails most? | Monitoring, feedback, error analysis, new test cases |

> **Rule of thumb** — Before any architecture, say two things: "**what does success look like in numbers**" and "**what happens when the model is wrong**". Those two answers shape everything else (human review, confidence thresholds, verification, sync vs async).

## The reference architecture

```flow
title: Reference architecture for an LLM feature
c: Client (web, mobile, API caller) [client]
b: Backend API: auth, tenant, validation
q: Queue (long or bulk work)
o: Orchestrator: workflow or agent [worker]
r: Retrieval: hybrid search + re-rank
t: Tools: internal APIs, DB queries, code
g: AI gateway: provider abstraction, routing, caching, limits
m: Model providers (Bedrock, OpenAI, self-hosted)
v: Validation + verification in code
s: Stores: results, prompts, traces, evals
c -> b
b -> o : short tasks
b -> q : long tasks
q -> o
o -> r
o -> t
o -> g
g -> m
o -> v
v -> s
```

| Layer | Responsibility | Why it matters |
|---|---|---|
| **Backend API** | Authentication, tenant context, input validation, rate limits | The model never decides who the user is |
| **Sync or async path** | Short tasks inline (with streaming); long or bulk tasks via a queue and workers, with status polling or notifications | Long LLM calls in a request thread cause timeouts and exhaust threads |
| **Orchestrator** | A fixed workflow (preferred when steps are known) or an agent loop | Decides the sequence of retrieval, tools and model calls |
| **Retrieval** | Hybrid search, re-ranking, permission filters | Grounding; see [Scalable RAG](#ai-12-scalable-rag) |
| **Tools** | Typed functions over internal APIs, using the caller's credentials | Exact data and actions; least privilege |
| **AI gateway** | One interface over providers; model routing; retries, timeouts, fallback provider; response and prompt caching; token and cost accounting per tenant; logging | Avoids lock-in, survives outages, controls cost |
| **Prompt registry** | Prompts stored and versioned outside code, with ids recorded on every output | Change prompts without redeploying; trace every output to its prompt |
| **Validation and verification** | Schema validation, business checks in code, confidence thresholds, human review queue | Catches wrong outputs before they cause harm |
| **Observability and evaluation** | Traces per request, eval sets in CI, online sampling, dashboards for quality, latency and cost | You can't improve what you can't see |
| **Guardrails** | Input screening (injection, PII), output filters, confirmation before actions | Safety and compliance |

> **From your work** — You've used Claude Sonnet and Haiku plus Amazon Nova on Bedrock for agents, Bedrock Claude for the Scope 3 analyser and ESG extraction, Azure OpenAI vision for bills, and you put OpenAI and Bedrock behind one `BaseLLMClient` in the matching service, switched by a `GENAI_CLIENT` flag. That's a good answer to "how do you avoid lock-in?": a thin provider interface, prompts stored outside code, and per-task model choice.

> **From your work** — Your prompts live in a `prompt_details` table keyed by report type and section, each extraction records the **`promptId`** on its result, and token limits are configurable per prompt. Interviewers like this because it shows prompts treated as versioned configuration: iterate without redeploying, and trace every output to the prompt that produced it. A natural next step to mention is an automated evaluation set that runs whenever a prompt row changes.

## Key design decisions, and how to justify them

| Decision | Options | How to decide |
|---|---|---|
| LLM or not | Rules, search, classic ML, small fine-tuned model, LLM | Use the cheapest thing that meets the quality bar; LLMs for language-heavy, varied inputs |
| Workflow or agent | Fixed steps vs model-chosen steps | Workflow when steps are known (more reliable, cheaper); agent for open-ended tasks |
| Model choice | Large vs small, provider, self-hosted | Per step: measured accuracy vs cost and latency on your eval set; data residency |
| Prompt vs RAG vs fine-tune | See [LLM fundamentals](#ai-01-llm-fundamentals) | Prompt first; RAG for knowledge; fine-tune for format/style/narrow tasks at scale |
| Sync vs async | Inline with streaming vs queue + workers | Async if it can take more than a few seconds or comes in bulk |
| Human in the loop | Fully automatic, review low-confidence, review everything | From the cost of a mistake and the measured accuracy; start with more review and reduce |
| Build vs buy | Managed (Bedrock Agents/AgentCore, Knowledge Bases) vs your own | Speed and operations vs control and cost at scale |

## Failure handling

| Failure | Handling |
|---|---|
| Provider timeout or 5xx | Timeout per call, bounded retries with backoff, then fallback model or provider |
| Rate limit (429) | Queue and retry with backoff; per-tenant quotas; spread across regions or providers |
| Invalid output (bad JSON, missing fields) | Validate, retry once with the error message, then mark for review |
| Low confidence | Route to a stronger model or a human; never silently accept |
| Input too large | Compress, split into parts sized to the limit, process per part, merge |
| Partial pipeline failure | Save per-step results; resume from the failed step; idempotent writes |
| Silent failure | Every failure carries a reason to the user and to metrics; never turn an error into an empty result |

> **From your work** — Your document pipeline uses a **factory** that routes PDFs, images and spreadsheets to format-specific processors; oversized PDFs are **compressed with Ghostscript, then split into page ranges sized to fit the request limit**; each chunk is extracted with Azure OpenAI vision using prompts **specialised by category and plant country**, and each chunk's result is saved separately so one failure doesn't lose the rest. Compress first, then split: fewer chunks means fewer calls and less cost.

> **From your work** — Your Scope 3 analyser is the queue pattern: the backend uploads a spreadsheet and sends an **SQS** message; a worker runs the three-phase LLM pipeline, tracks progress in an **`InputProcessingState` state machine** with a **`WorkflowTimer`**, and scales on Kubernetes. Your silent-data-loss RCA is the second lesson: an HTTP client that turned failures into an empty list produced "successful" uploads with no rows. Apply that to every LLM step: a failure must carry a reason all the way to the user.

## Rolling out an AI feature safely

1. **Offline**: eval set passes the agreed thresholds.
2. **Shadow mode**: runs on real traffic, results stored but not shown; compare with the current process.
3. **Human review**: show results to reviewers who accept or correct them; corrections become labels.
4. **Gradual rollout** behind a feature flag (internal users → one customer → 10% → all), with a kill switch.
5. **Automate by confidence**: auto-accept above a threshold that the data justifies; review the rest.
6. **Monitor** quality signals (edit rate, overrides), cost, latency and errors; review samples weekly.

## The cost model, in a sentence each

- Cost per task = calls per task × (input tokens × input price + output tokens × output price), plus retrieval and infrastructure.
- Biggest levers: avoid calls (caches, rules, small models), shrink input (caching, trimmed context and tool outputs), shorten output, route by difficulty, batch non-urgent work. See [Accuracy, tokens and latency](#ai-11-accuracy-tokens-latency).
- Track it **per feature and per tenant**, with budgets and alerts.

## Telling your project's story in an interview

Use this structure for "walk me through an AI system you built". It takes about 3–5 minutes, and every section invites a good follow-up.

| Part | What to say | Time |
|---|---|---|
| 1. **Context and problem** | Who had the problem, why it mattered, why existing approaches fell short | 30 s |
| 2. **Success criteria** | What "good" meant, in numbers if you have them; the cost of a mistake | 15 s |
| 3. **Architecture** | The main components and the request path; draw it if you can | 60–90 s |
| 4. **Two key decisions** | Each with the alternatives and why you chose this one | 60 s |
| 5. **Hardest problem** | What went wrong or was difficult, how you found it, how you fixed it | 45 s |
| 6. **Results** | Measured impact; be precise about what was and wasn't measured | 15 s |
| 7. **What you'd do next** | Honest improvements: evals, scale, cost, safety | 15 s |

> **From your work** — Your strongest "end to end" story is the agent platform: a supervisor and ESG, GHG-analytics and LCA specialists on Strands, one runtime per agent, OpenAPI-described Lambda tools, a weekly KPI-markdown job feeding a Bedrock Knowledge Base on OpenSearch Serverless, session attributes for tenant identity, `confirmed_by_user` for writes, deterministic process-chain rules, SSE streaming through the backend, Terraform for everything, and prompt caching plus tool-output caps for up to 40% lower input cost per call. Your second is the emission-factor matcher: per-category NER, bi-encoder retrieval, cross-encoder re-ranking, per-category thresholds and a GenAI fallback, with match latency cut from 8–13 ms to 2.3 ms. The [Experience: AI and LLM questions](#exp-03-ai-llm-questions) module scripts both.

> **In the wild** — Uber has written about its internal **GenAI Gateway**: one service in front of several model providers that handles authentication, logging, cost tracking, PII redaction and switching models, so product teams don't each integrate providers on their own. Many large companies built the same thing. The common thread is treating the model as one unreliable, expensive dependency inside a well-engineered system.

## Bad, good, great: "how did you take your AI feature to production?"

> **Bad** — "We wrote a prompt, tested it, and deployed it."

> **Good** — "We built an eval set from real documents, put the LLM behind a provider interface with timeouts and retries, validated outputs against a schema and moved long documents to a queue."

> **Great** — The good answer, plus: success criteria agreed with the business up front; prompts versioned in a database with the prompt id on every result; verification in code against independent data; shadow mode and human review before automation, with corrections feeding the eval set; per-tenant cost tracking with caching and model routing; and dashboards for quality, latency, cost and failure reasons, with every failure carrying a reason to the user.

> **Remember this** —
> - Frame the problem and success metrics first; ask "what happens when it's wrong?".
> - Layers: API (auth, tenant) → sync or async → orchestrator → retrieval and tools → AI gateway → validation → stores, evals and traces, with guardrails throughout.
> - Prefer workflows to agents when steps are known; choose models per step from your eval set.
> - Version prompts outside code; record the prompt id on every output.
> - Failures: timeouts, retries, fallback provider, validate-and-retry, resume per step, never silent.
> - Roll out with shadow mode, human review, flags and confidence thresholds.
> - Tell your story: context → success → architecture → two decisions → hardest problem → results → next steps.

> **30 seconds** — "I start from the problem and how we'll measure success, and decide what happens when the model is wrong. The architecture is a normal backend with the model as one dependency: auth and tenant context in the API, a queue and workers for long tasks, a workflow or agent that calls retrieval and tools, and a gateway over model providers with timeouts, fallbacks, caching and cost tracking. Prompts are versioned outside code, outputs are validated and verified in code, and an evaluation set runs on every change. We roll out through shadow mode and human review before automating by confidence."

## Practice

<details class="q"><summary>Your LLM provider has a 2-hour outage. What happens to your feature?</summary>

It should degrade, not die. The gateway's circuit breaker trips, and requests fail over to a second model or provider (with prompts already tested on it), or for async work the queue simply holds the jobs until recovery and they're retried. Users get a clear "processing delayed" status instead of errors. Afterwards, check that no job was lost or double-processed (idempotent writes).
</details>

<details class="q"><summary>Where would you put human review in an invoice-extraction system?</summary>

On outputs that fail validation, that fall below a confidence threshold, or where extracted totals disagree with independent data. Early on, review a larger share (even everything in shadow mode) to measure accuracy, then automate above the threshold the data justifies. Reviewers' corrections become labelled examples for the eval set and for tuning.
</details>

<details class="q"><summary>Why store prompts in a database rather than in code?</summary>

So you can change and roll back prompts without a deploy, keep versions per tenant, document type or language, run evals per version, and record which version produced each output for debugging and audit. The trade-off: prompt changes need the same review and testing discipline as code, so gate them with the eval set.
</details>

<details class="q"><summary>How do you decide between a fixed workflow and an agent?</summary>

If you can write down the steps in advance (extract, then classify, then validate), use a workflow: it's cheaper, faster, easier to test and to debug. Use an agent when the steps depend on what it finds (open-ended research, multi-tool troubleshooting), and then add step limits, permissions and confirmations.
</details>

## Traps

- Starting with the model instead of the problem and success metric.
- LLM calls inside request threads for long documents.
- No provider abstraction or fallback.
- Prompts hard-coded with no version recorded on outputs.
- Shipping without an eval set or human review stage.
- Quoting impact numbers you never measured.

## Learn more

- [AI system design](#ai-07-ai-system-design), [LLMs in production](#ai-05-llm-production), [Multi-agent architecture](#ai-13-multi-agent-architecture), [Evaluation](#ai-10-evaluation).
- Chip Huyen, *AI Engineering* (2025); Anthropic, "Building effective agents"; company engineering blogs on internal LLM gateways.
