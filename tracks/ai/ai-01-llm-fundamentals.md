# LLM fundamentals for backend engineers: tokens, transformers, inference and model choice
<!-- day: 1 | short: LLM fundamentals -->

Senior backend roles now expect you to build with LLMs, not research them. Interviewers want to know whether you understand enough of how a model works to make good engineering decisions: why long prompts are slow and expensive, why outputs vary, why a model invents facts, which model to pick for which job, and when to prompt, retrieve or fine-tune. This module gives you that working model. The rest of the track builds on it: [prompting and tools](#ai-02-prompting-tools), [RAG](#ai-03-embeddings-rag), [agents](#ai-04-agents) and [production](#ai-05-llm-production).

## What an LLM actually does

An LLM is a function that takes a sequence of **tokens** and returns a probability distribution over the **next token**. Generation is a loop: pick a token from that distribution, append it, run again. Everything else (chat, tool calls, JSON output, "reasoning") is built on that loop.

```flow
title: One LLM call, end to end
p: Prompt text [client]
t: Tokenizer\ntext → token IDs
m: Transformer\n(prefill all tokens)
d: Decode loop\none token at a time [worker]
o: Output text [client]
p -> t
t -> m
m -> d : KV cache
d -> o : streamed
```

### Tokens
- Models read and write **tokens**, sub-word pieces from a fixed vocabulary (byte-pair encoding or similar). In English, a token is roughly three-quarters of a word; code, numbers, non-English text and unusual formatting use more tokens per character.
- **Everything is measured in tokens:** context window limits, rate limits (tokens per minute), latency (output tokens per second) and cost (input and output tokens are billed separately, output usually costing several times more per token).
- Practical consequences: count tokens with the provider's tokenizer before sending large inputs; tables and JSON are token-hungry; numbers may be split oddly, which is one reason models are unreliable at arithmetic.

### The transformer in five sentences
1. Each token ID is mapped to an **embedding** vector; position information is added so order matters.
2. Each layer applies **self-attention**: every token looks at every earlier token and decides how much each matters, so meaning depends on context ("bank" near "river" vs "loan").
3. Each layer also has a feed-forward network that transforms each token's representation; dozens of such layers are stacked.
4. Chat models are **decoder-only** and **causal**: a token can only attend to tokens before it, which is what makes next-token generation possible.
5. The final layer outputs scores (logits) over the vocabulary; softmax turns them into probabilities for the next token.

> **Analogy** — Attention is like reading a contract with a highlighter: for each word you write, you glance back at the clauses that matter for it. The more text there is, the more glancing back you do, which is why long contexts cost more.

### Training stages (why models behave like assistants)
- **Pre-training:** predict the next token on a huge corpus. The model learns language, facts and patterns, but it's just a text continuer.
- **Instruction tuning (SFT):** fine-tuned on examples of instructions and good answers.
- **Preference tuning (RLHF, DPO, constitutional methods):** optimised towards responses people (or a reward model) prefer: helpful, honest, harmless, formatted well.
- The result knows things up to a **training cutoff**; anything later or private must come from the prompt (RAG, tools).

## Inference: where latency and cost come from

| Phase | What happens | Drives |
|---|---|---|
| **Prefill** | All input tokens are processed in parallel; attention keys and values are stored in the **KV cache** | Time to first token (TTFT); grows with prompt length |
| **Decode** | One output token per step, each reusing the KV cache | Output speed (tokens/second); total latency ≈ TTFT + output tokens ÷ speed |

- **Output length dominates latency.** A 2,000-token answer takes far longer than a 200-token one, whatever the prompt size. Ask for concise output, cap `max_tokens`, and use structured formats.
- **Long prompts raise TTFT and cost.** Attention work grows with context length; providers charge per input token. **Prompt caching** reuses the prefill of a stable prefix (system prompt, tool definitions, documents) across calls, cutting both.
- **Streaming** sends tokens as they're generated: perceived latency becomes TTFT, not total time. Use it for anything user-facing (SSE to the browser).
- **Throughput vs latency on self-hosted models:** batching many requests on one GPU (continuous batching, as in vLLM) raises throughput but adds latency per request.

> **From your work** — On your agent platform, the stable part of each call (system prompt and tool definitions) is cached with prompt caching, and tool outputs are capped from 150k to 40k characters, which cut computed input cost per call by up to 40%. Explain it with prefill: cached prefixes skip recomputation and are billed at a discount, and capping tool output reduces the tokens every later turn has to re-read.

## Sampling: why outputs vary

| Parameter | Effect | Use |
|---|---|---|
| **Temperature** | Scales the distribution: 0 ≈ always pick the most likely token; higher = more random | 0–0.3 for extraction, classification, code; higher for brainstorming |
| **Top-p (nucleus)** | Sample only from the smallest set of tokens whose probabilities sum to p | Usually tune temperature *or* top-p, not both |
| **Max tokens** | Hard cap on output length | Always set it; protects latency and cost |
| **Stop sequences** | End generation at a marker | Delimited formats |

- Temperature 0 is **not fully deterministic**: floating-point non-associativity on GPUs, batching with other requests, and silent model updates can change outputs. Design for variation: validate outputs, make pipelines idempotent, pin model versions, and store the model and prompt version with every result.

## Why models hallucinate, and what actually helps
- The model produces **plausible** continuations, not verified facts. When the answer isn't in its weights or the prompt, a confident-sounding guess is often the most probable continuation.
- What helps, in order of reliability:
  1. **Ground it:** put the source material in the context (RAG, tool results) and instruct it to answer only from that, saying "not found" otherwise.
  2. **Constrain the output:** schemas, enums, required citations to source chunks or page numbers.
  3. **Verify outside the model:** check extracted values against other data, validate references exist, recompute numbers in code.
  4. **Ask for less:** small, specific tasks fail less than "analyse this whole report".
- What doesn't: telling it "don't hallucinate" on its own.

> **From your work** — Your document-verification pipeline doesn't trust extraction blindly: it compares the values Azure OpenAI vision extracts from a bill with the user's submitted record and stores a **mismatch reason**. Your personal job-application orchestrator goes further: its resume renderer **rejects any employer, title or number not present in a verified fact bank**. Both are "verify outside the model", the strongest of the four.

## Choosing a model

| Dimension | Questions to ask |
|---|---|
| **Capability** | Does the task need reasoning, long-document understanding, code, vision, tool use? Test on your own examples, not leaderboards |
| **Latency** | Is a user waiting? Smaller models are much faster per token |
| **Cost** | Volume × tokens per call × price per token; small models are often an order of magnitude cheaper |
| **Context window** | Fits your largest realistic input, with room for output? |
| **Data and compliance** | Where is data processed and stored? Is it used for training? Region (EU data residency)? |
| **Operational** | Rate limits, availability SLA, provider in your cloud (Bedrock, Azure OpenAI, Vertex) vs direct API |

- **Route by task:** a small, fast model for classification, routing, extraction from short text; a large model for planning, complex reasoning and synthesis. Many systems use both: the small model first, escalating to the large one when confidence is low.
- **Reasoning ("thinking") modes** spend extra output tokens thinking before answering: better on multi-step problems, slower and costlier. Use them selectively.
- **Hosted API vs self-hosted open-weights:** hosted is simpler and usually best quality per effort; self-hosting (Llama, Mistral, Qwen on vLLM) makes sense for strict data control, very high steady volume, or fine-tuned small models, at the cost of GPU operations.

> **From your work** — You've used Claude Sonnet and Haiku plus Amazon Nova on Bedrock for agents, Bedrock Claude for the Scope 3 analyser and ESG extraction, Azure OpenAI vision for bills, and you put OpenAI and Bedrock behind one `BaseLLMClient` in the matching service, switched by a `GENAI_CLIENT` flag. That's a good answer to "how do you avoid lock-in?": a thin provider interface, prompts stored outside code, and per-task model choice.

## Prompt, retrieve or fine-tune?

| Approach | Good for | Not for |
|---|---|---|
| **Prompting** (instructions, examples, schema) | Most tasks; fast to iterate | Knowledge the model doesn't have |
| **RAG** (retrieve and put in context) | Private, fresh or large knowledge; citations | Changing style or behaviour deeply |
| **Tools / function calling** | Live data, actions, exact computation | Pure language tasks |
| **Fine-tuning** | Consistent format or style, narrow classification at lower cost and latency, small models matching big ones on one task | Teaching facts that change; first resort |
| **Training your own small model** | High-volume narrow tasks (NER, matching, classification) where latency and cost matter | General language tasks |

> **Rule of thumb** — Start with prompting on a strong model and an evaluation set. Add retrieval when knowledge is missing, tools when you need live data or actions, and fine-tune only when you've proven prompting can't hit the quality, latency or cost target.

> **From your work** — Your matching service is a good illustration of mixing them: **fine-tuned small models** (HuggingFace NER, bi- and cross-encoders) handle the high-volume path in milliseconds, and an **LLM fallback** handles only the hard tail below the confidence thresholds.

## Say it

> **30 seconds** — An LLM predicts the next token given the previous ones, using stacked self-attention layers; generation is a loop. Latency is time to first token, driven by prompt length, plus output tokens at the decode speed, so output length dominates. Cost is input and output tokens. Outputs vary with sampling and even at temperature zero, so I validate and version everything. Models hallucinate because they generate plausible text, so I ground them with retrieval or tools, constrain outputs with schemas, and verify in code. I pick models per task and keep providers behind an interface.

> **2 minutes** — I think about LLMs as a service with particular performance characteristics. Text becomes tokens, and everything is measured in tokens: limits, rate limits, cost and speed. A call has a prefill phase, which processes the whole prompt in parallel and builds the KV cache, and a decode phase that emits one token at a time. So time to first token grows with the prompt, total latency grows with the output, and I stream user-facing responses, cap output length, and use prompt caching for stable prefixes, which is how we cut per-call input cost by up to 40% on our agent platform, together with capping tool outputs. Sampling makes outputs non-deterministic, so pipelines validate outputs against schemas and store model and prompt versions with results. Hallucination comes from the model generating plausible text, so the fix is grounding, constraints and verification outside the model, like comparing extracted bill values with the user's submitted data. For model choice I test on our own examples and route: small, fast models for classification and short extraction, larger ones for reasoning, with providers behind one client interface. And I only fine-tune when prompting and retrieval can't meet the target; our high-volume matching path used small fine-tuned models with an LLM only for the hard tail.

## Scenarios

<details class="q"><summary>Your LLM feature's p95 latency is 25 seconds. Where do you look first?</summary>

Split latency into TTFT and decode time. Long TTFT points at huge prompts (trim context, retrieve fewer and better chunks, cache stable prefixes) or provider queueing (rate limits, region). Long decode points at long outputs: ask for concise or structured output, cap max tokens, or use a smaller, faster model for that step. Also check sequential calls that could run in parallel, and stream to the user so perceived latency drops to TTFT.
</details>

<details class="q"><summary>Product wants the same input to always give the same answer. Can you promise that?</summary>

Not strictly. Temperature 0 makes outputs much more stable, but GPU numerics, batching and provider-side model updates still cause variation. You can pin the model version, set temperature 0, constrain outputs (enums, schemas), cache results by input hash so repeated inputs return the stored answer, and validate outputs. If exact repeatability matters (audit), store the output and its model and prompt versions and serve that, rather than regenerating.
</details>

<details class="q"><summary>When would you fine-tune instead of prompting?</summary>

When a narrow, high-volume task needs lower latency or cost than a large model gives, or a consistent format or style that prompting can't hold, and you have (or can generate) good labelled data and an evaluation set proving the gain. Not to teach facts that change (use retrieval) and not before trying good prompts with examples. A fine-tuned small classifier or encoder for matching or tagging is a common, sensible case.
</details>

<details class="q"><summary>A 300-page report doesn't fit the context window. What are your options?</summary>

Retrieve only relevant sections (RAG over the report); chunk the document and run the task per chunk, then merge results (map-reduce), which works for extraction; summarise hierarchically for overviews; or use a long-context model if the task really needs the whole document at once (slower and costlier, and attention to the middle of very long contexts can be weaker). Choose by task: extraction → per-chunk with schema; questions → retrieval; summary → hierarchical.
</details>

## Traps

- Measuring prompts in words or characters instead of tokens.
- Ignoring output length when diagnosing latency.
- Assuming temperature 0 is deterministic.
- "Don't hallucinate" as the only defence.
- Choosing models from leaderboards rather than your own evaluation set.
- Fine-tuning to add knowledge.
- No `max_tokens`.
- Not recording model and prompt versions with results.
