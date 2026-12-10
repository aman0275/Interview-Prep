# Improving accuracy, cutting tokens and lowering latency
<!-- day: 8 | short: Accuracy, tokens, latency -->

Three requests you'll hear from every product manager, and from every interviewer: "**make it more accurate**", "**make it cheaper**" and "**make it faster**". They pull against each other: a bigger model and more context usually raise accuracy but cost more and run slower. This module gives you a toolbox for each, in the order you'd actually try them, and a way to explain the trade-offs.

> **Story** — A support assistant is right about 70% of the time, costs too much per conversation and takes 9 seconds to answer. The team's first instinct is "switch to the biggest model". That lifts accuracy to 76%, doubles the cost and makes it slower. A second team instead **looks at the failures**: half are questions where the right help article was never retrieved, a quarter are the model ignoring the instruction to ask for the order number. They fix retrieval and split the task into two small steps. Accuracy reaches 88%, they move the easy step to a smaller model, cache the long system prompt, and stream the answer. Cost halves and the first words appear in under a second. The lesson: **find where errors and tokens come from before buying a bigger model**.

## Part 1: improving accuracy

### First, find out why it's wrong

Accuracy work starts with **error analysis** ([Evaluation](#ai-10-evaluation)): read 50–100 failures and put each in a bucket. The bucket tells you the fix.

| Failure bucket | Typical fix |
|---|---|
| Didn't have the information | Better retrieval (RAG), give it the right tool or data |
| Had the information, didn't use it | Shorter, re-ranked context; put key facts at the start or end; quote-then-answer |
| Misunderstood the task | Clearer instructions, examples, split the task |
| Wrong format | Structured output / JSON schema, constrained decoding, validation + retry |
| Reasoning or maths errors | Let it think step by step, or do the maths in code via a tool |
| Made things up | Grounding with citations, "say I don't know" instructions, verification in code |
| Inconsistent between runs | Lower temperature, fixed examples, self-consistency voting |

### The accuracy ladder (cheapest first)

| Step | Technique | When it helps |
|---|---|---|
| 1 | **Clear instructions and structure**: role, task, constraints, output format, separated with tags or headings | Always; the most common fix |
| 2 | **Few-shot examples**: 2–5 representative input → output pairs, including a tricky one | Format and judgement calls the instructions can't express |
| 3 | **Structured output**: JSON schema or tool/function definitions; validate and retry on failure | Anything parsed by code |
| 4 | **Break the task up**: one narrow job per call (extract → classify → write), or a fixed pipeline | Long or mixed tasks; each step is easier and testable |
| 5 | **Grounding with retrieval** and **citations** | Facts that aren't in the model or change over time |
| 6 | **Tools for exact work**: calculators, SQL, code, APIs | Arithmetic, lookups, current data |
| 7 | **Reasoning**: ask it to think before answering, or use a reasoning model or "extended thinking" | Multi-step logic, maths, planning |
| 8 | **Self-consistency / verification**: sample several answers and vote, or have a second pass check the first against the source | High-stakes outputs, at extra cost |
| 9 | **Verify outside the model**: check extracted numbers against totals, IDs against the database, schemas in code | Whenever a deterministic check exists; the strongest guard |
| 10 | **Bigger or different model** | When the error analysis shows the model genuinely lacks the capability |
| 11 | **Fine-tuning** | A consistent format, style or narrow task at high volume, with hundreds to thousands of good examples; not for adding fresh facts |

> **Rule of thumb** — Prompt and structure first, then retrieval and tools, then decomposition and verification, and only then a bigger model or fine-tuning. Each step should be justified by the error analysis, and measured on the eval set.

### Hallucinations specifically

| Technique | How it helps |
|---|---|
| Ground in retrieved context, and instruct "answer only from the context" | Gives the model the truth to copy instead of guessing |
| Allow and reward "I don't know" | Removes the pressure to make something up |
| Require **citations** per claim, then **check** them | Unsupported claims become visible and testable |
| **Quote first, then answer** for long documents | Forces it to find the evidence before writing |
| Lower temperature for factual tasks | Less creative drift |
| Verify in code (sums, IDs, dates, allowed values) | Catches the errors that matter most |
| Narrow the task | Less room to wander |

> **From your work** — Your document-verification pipeline doesn't trust extraction blindly: it compares the values Azure OpenAI vision extracts from a bill with the user's submitted record and stores a **mismatch reason**. Your personal job-application orchestrator goes further: its resume renderer **rejects any employer, title or number not present in a verified fact bank**. Both are "verify outside the model", the strongest of the techniques.

> **From your work** — Your Scope 3 analyser splits the problem into three narrow phases: **Column Finder** (a column-fusion plan, with a fallback when confidence is low), **Categoriser** (distinct values in batches, run in parallel) and **Template Generator** (field mapping per category). Each phase has a small prompt and a checkable output, so failures are local and each prompt stays small. That's decomposition improving accuracy, cost and debuggability at once.

> **From your work** — Your ESG benchmark extraction injects a **KPI JSON schema** into the prompt, runs chunk-wise on Bedrock, retries with a **forced PDF split** when extraction fails, and normalises currency in code. Schema in, validation out, deterministic normalisation, bounded retry: a complete accuracy story.

## Part 2: token optimisation (cost)

### Where the tokens go

Cost ≈ (input tokens × input price) + (output tokens × output price), per call, × calls per task. Output tokens are usually several times more expensive per token than input. In agents and chats, the **same context is re-sent on every turn**, so input usually dominates the bill.

| Source of tokens | Example |
|---|---|
| System prompt and instructions | Repeated on every call |
| Tool definitions | Every tool's schema is sent on every agent step |
| Retrieved context | Top-k chunks, often too many |
| Conversation history | Grows every turn |
| Tool outputs | A database dump or web page pasted in full |
| Output | Long explanations nobody reads; hidden reasoning tokens in reasoning models |

### The token-cutting toolbox

| Lever | How | Typical effect |
|---|---|---|
| **Prompt caching** | Put stable content (system prompt, tools, long documents) first and mark it cacheable; providers bill cached input at a large discount and skip its prefill | Big savings on repeated prefixes; also faster TTFT |
| **Cap and trim tool outputs** | Return only needed fields, paginate, summarise, hard character limits | Stops one tool call from bloating every later turn |
| **Fewer, better chunks** | Re-rank and send the top 3–5 instead of the top 20; smaller chunks; drop duplicates | Less input, often **better** accuracy |
| **Manage conversation history** | Keep the last few turns verbatim, summarise older ones, drop resolved tool outputs | Keeps long sessions from growing without limit |
| **Short, structured outputs** | Ask for JSON or bullet points, set `max_tokens`, no restating the question | Output tokens are the expensive ones |
| **Model routing** | A small, cheap model for easy or high-volume steps (classification, extraction); a large one only for hard steps | Often the biggest saving |
| **Response caching** | Exact-match cache for repeated inputs; **semantic cache** (embedding similarity) for near-duplicates, with a high threshold | Repeated questions cost nothing |
| **Skip the LLM entirely** | Rules, lookups, small fine-tuned models or embeddings for the common cases; LLM only for the hard tail | Removes most calls |
| **Batch APIs** | Non-urgent jobs through a provider's batch endpoint (results within hours) | A large discount for work that can wait |
| **Control reasoning effort** | Use a lower thinking budget or non-reasoning mode for simple tasks | Reasoning tokens are billed as output |
| **Compact formats** | Send data as compact CSV/TSV or minimal JSON, not verbose XML or pretty-printed JSON with long keys | Fewer tokens for the same data |

> **From your work** — On your agent platform, the stable part of each call (system prompt and tool definitions) is cached with prompt caching, and tool outputs are capped from 150k to 40k characters, which cut computed input cost per call by up to 40%. Explain it with prefill: cached prefixes skip recomputation and are billed at a discount, and capping tool output reduces the tokens every later turn has to re-read.

> **From your work** — You have three more cost stories, each a different lever. The **translation service** resolves strings in order: **Redis, then the database, then the LLM**; only misses go to the model, and new results are written back to every tier, so repeated text never calls the model again. The **Scope 3 analyser** reuses a category when a value's embedding is **≥0.95 cosine-similar** to one seen before, skipping the LLM. Your **matching service** runs fine-tuned small models (NER, bi- and cross-encoders) on the high-volume path and calls an LLM only for the hard tail below the confidence thresholds. There's no hit-rate figure for the translation cache, so don't quote one.

> **Trap** — Prompt caching only works on an **identical prefix**. A timestamp, a user name or a shuffled tool list at the top of the prompt breaks it on every call. Put stable content first and variable content last.

> **Trap** — A semantic cache with a loose threshold returns the answer to a **different** question ("cancel my order" vs "can I order"). Use a high similarity threshold, include the tenant and important parameters in the key, and never semantically cache personalised or time-sensitive answers.

### Measure cost like any other metric

Track tokens in, tokens out, cached tokens and cost **per request, per feature and per tenant**, and alert on spikes (a loop in an agent, a prompt regression that doubled the context). Set per-tenant budgets and a maximum number of agent steps.

## Part 3: latency and response quality

### Where the time goes

Total time ≈ **time to first token (TTFT)** + (output tokens × time per output token) + everything around the model (retrieval, tools, network, retries).

| Lever | Improves |
|---|---|
| **Streaming** the response (SSE or WebSocket) | **Perceived** latency: users start reading in under a second |
| Shorter prompts and **prompt caching** | TTFT (less prefill) |
| Shorter outputs (`max_tokens`, concise format) | Total time (fewer decode steps) |
| **Smaller or faster model** for the step | Both TTFT and tokens/second |
| **Parallelism**: run independent LLM calls, retrievals and tool calls at the same time | Wall-clock time of pipelines and agents |
| Fewer sequential steps: merge steps, avoid unnecessary agent loops | Total time of multi-step flows |
| **Speculative work**: start retrieval while classifying intent; prefetch likely tools | Hides latency |
| Caching (response, retrieval results, embeddings) | Skips work entirely |
| Region and provider choice; provisioned throughput | Network time, queueing at busy times |
| **Timeouts, hedged requests and fallbacks** | Tail latency (p95/p99) |
| Async processing for long jobs (queue + notify) | Users don't wait at all |

> **From your work** — Your backend calls `InvokeAgentRuntime` and **streams SSE** to the portal, so users see the agent's answer as it's produced. Your translation service runs cache misses in **parallel batches of 20 with a timeout**, so one slow batch doesn't hold up the whole page. And your Scope 3 analyser runs long work as an **SQS-driven worker** with a state machine, so nobody waits on an HTTP request for minutes.

### Quality and latency together

- **Route by difficulty**: a fast model answers simple requests; a classifier (or the fast model's own confidence) escalates hard ones to a bigger or reasoning model.
- **Draft fast, verify selectively**: produce the answer with a fast model and run an expensive check only when the stakes or the uncertainty are high.
- **Show progress** in multi-step agents ("Searching policies…", "Checking your order…") so a 10-second task feels responsive.
- **Give partial results early**: stream the summary first, details after.

> **Rule of thumb** — Users judge speed by **when something appears** and **whether it's moving**. Stream first, then shorten, then parallelise, then switch models.

## The trade-off table to talk through

| Change | Accuracy | Cost | Latency |
|---|---|---|---|
| Bigger model | ↑ (usually) | ↑↑ | ↑ |
| More retrieved context | ↑ then ↓ (noise) | ↑ | ↑ (TTFT) |
| Re-ranking to fewer chunks | ↑ | ↓ | small ↑ for the re-ranker, ↓ for the LLM |
| Reasoning / thinking | ↑ on hard tasks | ↑ | ↑↑ |
| Task decomposition | ↑ | ± (more calls, smaller each) | ↑ if sequential, ↓ if parallel |
| Prompt caching | — | ↓ | ↓ TTFT |
| Small model for easy steps | ↓ slightly or — | ↓↓ | ↓ |
| Self-consistency (n samples) | ↑ | × n | ↑ (or parallel) |
| Response cache | — (if precise) | ↓↓ | ↓↓ |

> **In the wild** — Anthropic, OpenAI and Google all added prompt caching to their APIs in 2024, and the documented savings are large because agents and chat apps resend the same system prompt, tools and documents on every turn. Many production teams report that routing most traffic to small models and escalating only hard cases is the single biggest cost reduction they made.

## Bad, good, great: "our LLM feature is too expensive"

> **Bad** — "Switch to a cheaper model." Without measurement, you might lose the accuracy that made the feature worth it.

> **Good** — Measure tokens per request by source, cache the stable prefix, cap tool outputs, send fewer re-ranked chunks, shorten outputs, and route easy steps to a smaller model, checking each change on the eval set.

> **Great** — All of that, plus: find calls you can avoid entirely (exact and embedding caches, rules or small models for the common cases), move non-urgent work to batch APIs, track cost per feature and per tenant with budgets and alerts, cap agent steps, and present the result as a dashboard of cost, accuracy and latency together so the team trades them off deliberately.

> **Remember this** —
> - Accuracy: error analysis first; then instructions, examples, structured output, decomposition, retrieval, tools, reasoning, verification in code; bigger model and fine-tuning last.
> - Hallucinations: ground, cite, allow "I don't know", verify outside the model.
> - Tokens: prompt caching (stable prefix first), cap tool outputs, fewer re-ranked chunks, trim history, short outputs, model routing, caches, batch APIs, skip the LLM when you can.
> - Latency: stream, shorten prompt and output, smaller model, parallelise, fewer sequential steps, async for long jobs.
> - Measure all three on every change; they trade off.

> **30 seconds** — "I start with error analysis to see why answers are wrong, then fix the biggest bucket: usually clearer instructions, structured output, better retrieval, or splitting the task, with verification in code for anything checkable. For cost, I look at where tokens go: I cache the stable prefix, cap tool outputs, send fewer re-ranked chunks and route easy steps to a smaller model. For latency I stream, keep prompts and outputs short and run independent calls in parallel. On my agent platform, prompt caching and capping tool outputs cut input cost per call by up to 40%."

## Practice

<details class="q"><summary>Adding more retrieved chunks made answers worse. Why?</summary>

More chunks bring more irrelevant or conflicting text, models use information in the middle of long contexts less reliably ("lost in the middle"), and the relevant chunk gets diluted. Retrieve more candidates but **re-rank** and send only the top few, deduplicate, and put the most relevant first.
</details>

<details class="q"><summary>Your prompt caching hit rate is near zero. What do you check?</summary>

Whether the prefix is byte-identical across calls: timestamps, request ids, user names or dynamic content near the top; tool definitions in a different order each time; a minimum cacheable length not reached; cache breakpoints in the wrong place; or calls spread too far apart for the cache's lifetime. Move stable content to the front and variable content to the end.
</details>

<details class="q"><summary>When would you fine-tune instead of improving the prompt?</summary>

When you have a narrow, high-volume task with a stable format, hundreds to thousands of good examples, and prompting plus examples has plateaued, or when a fine-tuned small model can replace a large one for big cost and latency savings. Not to teach new or changing facts (use retrieval), and not before you have an eval set to prove it helped.
</details>

<details class="q"><summary>A reasoning model is more accurate but takes 25 seconds. How do you use it without making the product feel slow?</summary>

Route only hard requests to it (a fast model or classifier decides), use a lower reasoning budget where enough, stream visible progress and partial results, or run it asynchronously and notify the user when the detailed answer is ready. Measure whether the accuracy gain on those hard cases is worth the wait.
</details>

<details class="q"><summary>How do you make an extraction pipeline's numbers trustworthy?</summary>

Schema-constrained output, then checks in code: required fields present, units normalised, totals equal the sum of line items, values within plausible ranges, and comparison with any independent source (like the user's submitted figure). Mismatches get a stored reason and go to human review instead of being accepted silently.
</details>

## Traps

- Upgrading the model before reading the failures.
- Stuffing more context in to "help" the model.
- Breaking prompt caching with dynamic content at the top.
- Loose semantic caching that answers the wrong question.
- Optimising cost without re-running the eval set.
- Measuring average latency, not TTFT and p95.
- Fine-tuning to add facts.

## Learn more

- [LLMs in production](#ai-05-llm-production), [Prompting for production](#ai-02-prompting-tools), [Evaluation](#ai-10-evaluation), [LLM internals](#ai-09-llm-internals) (why prefill and decode behave as they do).
- Provider documentation on prompt caching, batch APIs and structured outputs; Anthropic's "Building effective agents" on decomposition and workflows.
