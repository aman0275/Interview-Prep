# How LLMs work inside: tokens, attention, training and inference
<!-- day: 7 | short: LLM internals -->

[LLM fundamentals](#ai-01-llm-fundamentals) gave you the five-sentence version. This module opens the box properly, one piece at a time, so you can answer the deeper follow-ups: "**What does attention actually compute?**", "**Why is the KV cache so big?**", "**What's the difference between pretraining, SFT and RLHF?**" and "**Why can't the model count the r's in 'strawberry'?**". No maths beyond multiplication is needed to explain any of it well.

> **Story** — Your phone keyboard suggests the next word from the last word or two. Now imagine a keyboard that has read a large part of the internet and looks at **the last 100,000 words** you typed, weighing which earlier words matter for the next one. That's an LLM. Everything else in this module, tokens, attention, the KV cache, fine-tuning, is detail about how that "super autocomplete" is built, taught to be helpful, and run fast.

## The whole pipeline on one screen

```flow
title: From text to the next token
t: "The cat sat on the" [client]
k: Tokenizer → token ids
e: Embedding lookup → one vector per token
b: N transformer blocks (attention + MLP)
l: Final layer → a score (logit) per vocabulary token
s: Softmax → probabilities
p: Sample one token: "mat"
a: Append and repeat [worker]
t -> k
k -> e
e -> b
b -> l
l -> s
s -> p
p -> a
a -> b
```

1. **Tokenize** the text into ids.
2. **Embed**: each id becomes a vector of a few thousand numbers.
3. Pass the vectors through **N identical blocks** (dozens of them). Each block lets every token **look at earlier tokens** (attention) and then **think on its own** (MLP).
4. The final vector at the last position is turned into a **score for every token in the vocabulary** (often 100K+ tokens).
5. **Softmax** turns scores into probabilities; **sampling** picks one.
6. Append it and **repeat**. That loop is why generation is one token at a time.

## Step 1: tokens

Models don't see letters or words; they see **tokens**, chunks of text from a fixed vocabulary. Most modern models use **Byte Pair Encoding (BPE)**:

1. Start with single bytes as the vocabulary.
2. Count which pair of adjacent tokens appears most often in a huge text sample.
3. Merge that pair into a new token. Repeat until the vocabulary is the target size (for example 100K–200K tokens).

So common words become one token (" the"), rarer words split into pieces ("unbelievable" → "un", "believ", "able"), and anything can still be encoded byte by byte.

| Consequence | Why |
|---|---|
| "How many r's in strawberry?" used to fail | The model sees tokens like "straw" + "berry", not letters |
| Arithmetic on long numbers is shaky | Numbers split into odd chunks ("12345" → "123" + "45") |
| Non-English text costs more | Fewer merges were learned for it, so more tokens per word, so more cost and less fits in context |
| Rule of thumb: 1 token ≈ ¾ of an English word | ~1,000 tokens ≈ 750 words |
| Trailing spaces and odd formatting change the tokens | Prompts that look the same can tokenize differently |

> **Say it** — "LLMs work on tokens, not characters, usually from a byte-pair-encoding vocabulary. That explains several quirks: spelling and letter counting are hard, numbers get split oddly, and non-English text uses more tokens, which costs more and fills the context faster."

## Step 2: embeddings and position

Each token id indexes a row in an **embedding table**: a learned vector (say 4,096 numbers) that captures the token's meaning. Tokens with similar meanings end up with similar vectors.

Attention by itself doesn't know word order ("dog bites man" vs "man bites dog"), so the model adds **position information**. Most current models use **RoPE** (rotary position embeddings), which rotates the vectors by an angle that depends on position, so attention scores naturally depend on **how far apart** two tokens are. Techniques that stretch RoPE are one way context windows were extended.

## Step 3: attention, the core idea

> **Analogy** — Reading the sentence "The animal didn't cross the street because **it** was too tired", you know "it" means the animal. To work that out, "it" **asks a question** ("which earlier word am I referring to?"), every earlier word **offers a label** describing itself, and "it" gathers information mostly from the word whose label best matches its question. That's attention: **Query, Key, Value**.

For each token, the block computes three vectors from its current representation:

| Vector | Role | Library analogy |
|---|---|---|
| **Query (Q)** | What this token is looking for | Your search question |
| **Key (K)** | What this token offers, for matching | The label on a book's spine |
| **Value (V)** | The information it passes on if chosen | The book's content |

The computation for one token:
1. **Score**: dot product of its Query with every earlier token's Key (how well they match).
2. **Scale and softmax**: divide by √(dimension) to keep numbers stable, then softmax so the scores become weights that sum to 1.
3. **Mix**: the output is the weighted sum of the Values.

In one line: `Attention(Q, K, V) = softmax(Q·Kᵀ / √d) · V`.

- **Causal mask**: in a decoder model, a token can only attend to **earlier** tokens, never future ones, which is what makes next-token training honest.
- **Multi-head attention**: the model runs many attention "heads" in parallel (32, 64, more), each with its own Q, K, V, so different heads can track different relationships (grammar, which noun a pronoun means, code brackets). Their outputs are combined.
- **Cost**: every token attends to every earlier token, so attention is **O(n²)** in context length. That's why long contexts are expensive, and why tricks like **FlashAttention** (computing attention in GPU-friendly tiles without storing the full n × n matrix) matter.

## Step 4: the rest of a transformer block

```flow
title: One transformer block (repeated N times)
x: Input vectors (the residual stream)
n1: Normalise (RMSNorm)
at: Multi-head attention (look at earlier tokens)
r1: Add back to the stream (residual)
n2: Normalise
m: MLP / feed-forward (process each token)
r2: Add back to the stream (residual)
x -> n1
n1 -> at
at -> r1
r1 -> n2
n2 -> m
m -> r2
```

| Piece | What it does |
|---|---|
| **MLP (feed-forward)** | A two-layer network applied to each token separately; holds much of the model's "knowledge". Most of the parameters live here |
| **Residual connections** | Each sub-layer **adds** its output to the running vector instead of replacing it, so information and gradients flow through dozens of layers. Think of a shared notepad every layer writes onto |
| **Normalisation** (LayerNorm / RMSNorm) | Keeps the numbers in a stable range so training doesn't blow up |
| **Decoder-only** | GPT, Claude, Llama and most chat models use only this decoder stack. (The original 2017 transformer had an encoder too, for translation; BERT is encoder-only, used for embeddings and classification) |

**Rough sizes**: a "7B" model has about 7 billion learned numbers (weights). At 16-bit precision that's 2 bytes each, so about **14 GB** just to hold the weights. A 70B model needs about 140 GB, which is why big models run across several GPUs.

## Step 5: training, in three stages

| Stage | Data | Teaches the model | Result |
|---|---|---|---|
| **1. Pretraining** | Trillions of tokens of web, books, code | Predict the next token | A "base model": knows a lot, but just continues text (ask a question, it may write more questions) |
| **2. Supervised fine-tuning (SFT)** | Thousands to millions of example conversations written or checked by people | Respond like a helpful assistant, follow instructions, use formats | An instruction-following model |
| **3. Preference tuning** | Pairs of answers ranked better/worse | Prefer helpful, honest, harmless answers | The chat model you use |

Preference tuning methods:
- **RLHF**: train a **reward model** on human rankings, then optimise the LLM with reinforcement learning (often PPO) to score well, while a penalty keeps it close to the SFT model.
- **DPO** (direct preference optimisation): skips the separate reward model and learns directly from preferred/rejected pairs. Simpler and widely used.
- **RL with verifiable rewards**: for maths and code, reward answers that a checker confirms are correct. This is how **reasoning models** learned to produce long "thinking" before answering: thinking longer earned more correct answers.

> **Say it** — "Pretraining on a huge text corpus gives knowledge and language; supervised fine-tuning on example conversations teaches the assistant format; preference tuning, RLHF or DPO, teaches it which answers people prefer. Reasoning models add reinforcement learning on problems with checkable answers, which teaches them to think step by step before answering."

**Where hallucinations come from**: pretraining rewards **plausible** continuations, not true ones. When the model doesn't know, the most plausible-sounding text is often a confident guess. Fine-tuning reduces this but can't remove it, which is why production systems **ground** answers in retrieved sources and **verify** outputs ([Improving accuracy](#ai-11-accuracy-tokens-latency)).

## Step 6: inference, where latency and cost come from

### Prefill and decode

| Phase | What happens | Speed is limited by | Sets |
|---|---|---|---|
| **Prefill** | All prompt tokens are processed **in parallel**; their Keys and Values are stored | GPU compute | **Time to first token (TTFT)** |
| **Decode** | One new token per step; each step reads all the stored Keys and Values | **Memory bandwidth** (reading weights and cache) | **Tokens per second** and total time |

That's why output tokens are priced higher than input tokens, and why a long output feels slow even with a short prompt.

### The KV cache

During decode, the model would otherwise recompute Keys and Values for every earlier token at every step. Instead it **caches** them: the **KV cache**. Its size grows with every token:

`KV cache per token = 2 (K and V) × layers × KV heads × head size × bytes per number`

Example: a 7B-class model with 32 layers, 32 heads of 128 dimensions, 16-bit numbers: 2 × 32 × 32 × 128 × 2 bytes ≈ **0.5 MB per token**. A 4,000-token conversation needs about **2 GB** of GPU memory, per user. That's what limits how many users one GPU can serve.

Tricks that shrink or share it:

| Trick | How |
|---|---|
| **Grouped-query attention (GQA)** / multi-query | Several query heads share one Key/Value head, so the cache is several times smaller |
| **PagedAttention** (vLLM) | Stores the cache in fixed-size pages like OS virtual memory, so little memory is wasted and prefixes can be shared |
| **Prefix / prompt caching** | Reuse the KV cache for a prompt prefix seen before (same system prompt, same document), skipping its prefill |
| KV cache quantisation | Store K and V in 8 bits or fewer |

### Batching

A GPU is badly underused serving one request. **Continuous batching** adds and removes requests from the running batch at every decode step, so short requests don't wait for long ones and the GPU stays busy. This is why serving engines like vLLM, TensorRT-LLM and SGLang reach much higher throughput than naive serving.

### Sampling

| Setting | Effect |
|---|---|
| Greedy (temperature 0) | Always the top token: most repeatable, can loop or be bland |
| **Temperature** | Divides the scores before softmax: low = sharper, safer; high = flatter, more varied |
| **Top-k** | Sample only from the k most likely tokens |
| **Top-p** (nucleus) | Sample from the smallest set of tokens whose probabilities add up to p (e.g. 0.9) |
| **Constrained decoding** | Only allow tokens that keep the output valid against a JSON schema or grammar |

## Making models smaller and faster

| Technique | Idea | Trade-off |
|---|---|---|
| **Quantisation** | Store weights in 8 or 4 bits instead of 16 | 2–4× less memory and faster decode; small quality loss, larger at 4 bits |
| **Mixture of experts (MoE)** | Many MLP "experts" per layer; a router sends each token to only a few | A huge total model, but each token uses a fraction of it (e.g. Mixtral 8×7B uses 2 of 8 experts per token). All experts still need memory |
| **Speculative decoding** | A small draft model guesses several tokens; the big model checks them all in one pass and keeps the correct prefix | 2–3× faster decode with identical output quality |
| **Distillation** | Train a small model to imitate a large one's outputs | Much cheaper; loses some capability |
| **LoRA fine-tuning** | Train small add-on matrices instead of all weights | Cheap to train and to store many variants |

> **In the wild** — The 2017 Google paper "Attention Is All You Need" introduced the transformer for translation. OpenAI's GPT series kept only the decoder half and scaled it up; GPT-3 (2020) showed that a big enough next-token predictor can do new tasks from a few examples in the prompt. ChatGPT (2022) was that kind of model plus SFT and RLHF. Since then, most of the progress you'll be asked about (long context, cheap serving, reasoning) came from the training and inference techniques in this module rather than from a new architecture.

## Bad, good, great: "explain how an LLM generates an answer"

> **Bad** — "It searches its database for the answer." There's no database; it predicts tokens.

> **Good** — "The text is tokenized, embedded, passed through transformer layers where attention lets each token use earlier context, and the model outputs probabilities for the next token. It samples one, appends it, and repeats."

> **Great** — The good answer, plus the two phases and their cost: "Prefill processes the prompt in parallel and builds the KV cache, which sets time to first token; decode generates one token at a time and is limited by memory bandwidth, which sets speed and why output tokens cost more. The KV cache grows with context, which limits concurrency per GPU, so serving uses continuous batching, paged KV caches and prefix caching. And because training rewards plausible text, it can hallucinate, so in production I ground it with retrieval and verify outputs."

> **Rule of thumb** — When an interviewer asks "why is X slow or expensive in LLMs", the answer is almost always one of: **context length** (O(n²) attention, bigger KV cache, longer prefill), **output length** (sequential decode), or **model size** (memory bandwidth).

> **Remember this** —
> - Tokens (BPE) → embeddings + position (RoPE) → N blocks of attention + MLP with residuals → logits → softmax → sample → repeat.
> - Attention: Query matches Keys, weights mix Values; causal mask; multi-head; O(n²) in context.
> - Training: pretraining (next token) → SFT (assistant behaviour) → RLHF/DPO (preferences) → RL with verifiable rewards (reasoning).
> - Prefill = parallel, sets TTFT; decode = sequential, memory-bound, sets speed.
> - KV cache ≈ 0.5 MB per token on a 7B-class model; shrunk by GQA, paged, reused by prefix caching.
> - Quantisation, MoE, speculative decoding and distillation make serving cheaper.

> **30 seconds** — "An LLM is a decoder-only transformer trained to predict the next token. Text becomes tokens, then vectors; in each layer, attention lets every token pull information from earlier tokens using queries, keys and values, and an MLP processes it. The last layer gives a probability for every possible next token, one is sampled and the loop repeats. Pretraining gives knowledge, fine-tuning and preference tuning make it a helpful assistant. At inference, prefill processes the prompt in parallel and builds a KV cache, and decode generates token by token, which is why output length drives latency."

> **2 minutes** — Add the Q/K/V explanation with the pronoun example, the O(n²) cost and FlashAttention, the KV cache size calculation and how GQA, paged attention and prefix caching reduce it, continuous batching, RLHF vs DPO vs RL for reasoning, and quantisation, MoE and speculative decoding as the main efficiency levers.

## Practice

<details class="q"><summary>Why does doubling the context length more than double the cost of attention?</summary>

Each token attends to every earlier token, so the number of token pairs grows with the square of the length: double the context, roughly four times the attention work. The KV cache grows linearly, so memory per request also doubles, reducing how many requests fit on a GPU. FlashAttention reduces memory traffic but not the quadratic number of comparisons.
</details>

<details class="q"><summary>Why are output tokens more expensive and slower than input tokens?</summary>

Input tokens are processed together in one parallel prefill pass, which uses the GPU efficiently. Output tokens are generated one at a time, and each step must read the model's weights and the whole KV cache from memory, so decode is limited by memory bandwidth and can't be parallelised within one request.
</details>

<details class="q"><summary>What does an attention head "look for"? Give an example.</summary>

Each head learns its own query, key and value projections, so it specialises. Studies of trained models find heads that link pronouns to the nouns they refer to, heads that track matching brackets or quotes in code, and "induction heads" that spot a repeated pattern ("A B … A") and predict that B comes next, which supports copying from context.
</details>

<details class="q"><summary>What's the difference between RLHF and DPO?</summary>

Both use pairs of preferred and rejected answers. RLHF first trains a separate reward model on those preferences, then uses reinforcement learning to make the LLM score highly while staying close to its starting point. DPO skips the reward model and the RL loop, turning the preferences directly into a training loss on the LLM. DPO is simpler and more stable to run; RLHF-style methods can be more flexible.
</details>

<details class="q"><summary>How does speculative decoding speed things up without changing the output?</summary>

A small, fast draft model proposes several next tokens. The large model then processes all of them in a single parallel pass (like prefill) and checks each against what it would have produced. It keeps the longest correct prefix and generates the next token itself. Because the large model has the final say on every token, the output distribution is the same; you just get several tokens per expensive pass when the draft guesses well.
</details>

<details class="q"><summary>A 70B model at 16-bit precision: roughly how much GPU memory, and what would you do to fit it on fewer GPUs?</summary>

Weights alone are about 140 GB (70B × 2 bytes), plus the KV cache for concurrent requests and some overhead, so it needs several 80 GB GPUs. Quantising to 8 bits halves the weights to about 70 GB; 4 bits brings them to about 35–40 GB, with some quality loss to measure on your own evaluation set. Grouped-query attention and KV cache quantisation reduce the per-request memory.
</details>

## Traps

- Saying the model "looks things up" or "understands" in a human sense. It predicts tokens.
- Forgetting the causal mask (tokens never see the future).
- Confusing prefill (TTFT, compute-bound) with decode (tokens/s, memory-bound).
- Claiming temperature 0 is perfectly deterministic.
- Treating MoE as "uses less memory". It uses less **compute per token**; all experts still need memory.
- Mixing up SFT and RLHF.

## Learn from Andrej Karpathy

Andrej Karpathy (a founding member of OpenAI and former head of AI at Tesla) has the clearest free explanations of how LLMs work, from "what is it" to "build one yourself". Watch in this order:

| Resource | What you get | When |
|---|---|---|
| **"Intro to Large Language Models"** (YouTube, ~1 hour talk) | The big picture: what an LLM is, training stages, the "LLM as an operating system" view, security risks | First: before or alongside this module |
| **"Deep Dive into LLMs like ChatGPT"** (YouTube, ~3.5 hours) | Pretraining data, tokenization, the neural network, inference, SFT, RL and reasoning models, hallucinations, explained for a general audience | The best single resource for this module |
| **"How I use LLMs"** (YouTube) | Practical use: models, tools, thinking modes, file and voice inputs | For product intuition |
| **"Let's build the GPT Tokenizer"** (YouTube) + `minbpe` (GitHub) | BPE from scratch, and why tokenization causes so many quirks | With Step 1 above |
| **"Let's build GPT: from scratch, in code, spelled out"** (YouTube) + `nanoGPT` (GitHub) | A working transformer in a few hundred lines: attention, blocks, training | With Steps 3–4 above, if you want to see code |
| **Neural Networks: Zero to Hero** (YouTube playlist) | From backpropagation (`micrograd`) through language models (`makemore`) to GPT | For a full, hands-on foundation |
| **"Let's reproduce GPT-2 (124M)"** (YouTube) + `llm.c`, `nanochat` (GitHub) | Training a real model end to end and the engineering of making it fast | Optional depth |

> **Rule of thumb** — For interviews, the two talks ("Intro to LLMs" and "Deep Dive into LLMs like ChatGPT") give you most of the vocabulary and stories you need. The build-from-scratch videos are for when you want the mechanics to really click.
