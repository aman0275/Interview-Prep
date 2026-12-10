# Evaluating LLM systems: frameworks, metrics and doing it in practice
<!-- day: 7 | short: AI evaluation -->

"How do you know your LLM feature works?" is now one of the most common AI interview questions, and the weakest answer is "we tested it and it looked good". Evaluation is what turns prompt-tweaking into engineering. This module explains **why** evaluation is hard for LLMs, **what to measure** for each kind of task, **how to build an evaluation set**, **how to use an LLM as a judge without fooling yourself**, and **which frameworks** to name.

> **Story** — A team improves their invoice-extraction prompt so the summaries read more naturally. Everyone who tries it agrees it's better. Two weeks later, finance finds that **8% of invoices** now have the tax amount in the total field. Nobody noticed because nobody re-checked the hundreds of tricky invoices the old prompt handled. A 200-example evaluation set with field-level checks, run automatically on every prompt change, would have caught it in five minutes. That's the whole argument for evals.

## Why LLM evaluation is different

| Normal software | LLM features |
|---|---|
| Same input → same output | Outputs vary run to run |
| A test passes or fails | Many answers can be "right"; quality is a spectrum |
| Changing code changes the behaviour you changed | Changing one word in a prompt, or the model version, can change behaviour everywhere |
| Unit tests cover the logic | You need a **dataset** of realistic inputs and a way to **score** outputs |

> **Analogy** — Testing an LLM feature is less like unit-testing a function and more like grading exams. You need a good set of questions (the dataset), an answer key or a marking rubric (the metrics), a fair marker (code, a human or an LLM judge), and you mark every new version of the student on the same exam.

## The evaluation stack, from cheapest to most expensive

| Layer | What | Cost | Catches |
|---|---|---|---|
| **1. Deterministic checks** | Code: valid JSON? Schema matches? Required fields present? Value in range? Contains a citation? Under the length limit? | Free, instant | Format and contract failures (often the majority) |
| **2. Reference-based metrics** | Compare with a known correct answer: exact match, field-level match, F1, numeric tolerance | Cheap | Wrong extractions and classifications |
| **3. LLM-as-judge** | A model scores against a rubric: faithful? relevant? complete? | Moderate | Open-ended quality where there's no single right answer |
| **4. Human review** | Experts label or rank a sample | Expensive, slow | Ground truth; calibrating the judge; subtle domain errors |
| **5. Online signals** | Real usage: thumbs, edits, acceptance, retries, task completion, A/B tests | Needs traffic | What actually matters to users |

> **Rule of thumb** — Push as much as possible down to layers 1 and 2. Use an LLM judge only where code can't decide, and check the judge against human labels.

## What to measure, by task type

### Classification and routing (intent detection, categorisation, triage)

| Metric | Meaning |
|---|---|
| Accuracy | % correct (misleading when classes are imbalanced) |
| **Precision** | Of the items labelled X, how many really are X (cost of false alarms) |
| **Recall** | Of all real X items, how many were found (cost of misses) |
| **F1** | Balance of precision and recall |
| Confusion matrix | Which classes get confused with which: tells you what to fix |

### Extraction (documents, forms, invoices)

| Metric | Meaning |
|---|---|
| **Field-level accuracy** | Per field, % exactly right (after normalising units, dates, whitespace) |
| Numeric tolerance match | Within 0.5% or one rounding step for amounts |
| Document-level exact match | All fields right: the strictest, closest to "no human needed" |
| Missing vs wrong | Missing a field is usually safer than inventing one; count them separately |
| Format-valid rate | % of outputs that parse against the schema |

### Retrieval (the R in RAG)

| Metric | Meaning |
|---|---|
| **Recall@k** / hit rate | Is a relevant chunk in the top k results? The most important retrieval metric: if it's not retrieved, the model can't use it |
| Precision@k | What fraction of the top k is relevant (noise you pay tokens for) |
| **MRR** (mean reciprocal rank) | How high the first relevant result appears |
| nDCG | Rewards putting the most relevant results first, with graded relevance |
| Context precision / recall (RAGAS-style) | LLM-judged versions: is the retrieved context relevant, and does it contain what the reference answer needs? |

### Generation (answers, summaries, RAG answers)

| Metric | Meaning |
|---|---|
| **Faithfulness / groundedness** | Is every claim supported by the provided context? The key anti-hallucination metric |
| **Answer relevance** | Does it answer the question that was asked? |
| Correctness vs reference | Does it match a reference answer in meaning? |
| Completeness | Does it cover all required points? |
| **Citation accuracy** | Do the cited sources actually support the sentences they're attached to? |
| BLEU / ROUGE | Word-overlap with a reference; cheap but weak for LLM output (a correct paraphrase scores low) |
| Semantic similarity / BERTScore | Embedding-based closeness to a reference; better than word overlap, still not a judgement of truth |

### Agents

| Metric | Meaning |
|---|---|
| **Task success rate** | Did it achieve the goal (checked against the final state, e.g. the right record was created)? |
| Tool-call accuracy | Right tool, right arguments? |
| Trajectory quality | Reasonable steps, no loops, no unnecessary calls |
| Steps, tokens and cost per task | Efficiency; agents can succeed expensively |
| Safety violations | Unconfirmed writes, actions outside permissions, data leaks |

### Safety and operations (for every system)

| Metric | Meaning |
|---|---|
| Jailbreak / prompt-injection success rate | % of an adversarial set that gets through |
| PII leakage, toxicity | From classifiers or rules |
| Refusal rate | Too high = unhelpful; too low on harmful requests = unsafe |
| **Latency** (TTFT, p50/p95 total), **cost per request**, tokens in/out | The non-functional side: a better prompt that doubles cost may not be better |

## Building an evaluation set (the part that matters most)

1. **Start from real data.** Sample production inputs (anonymised), not made-up ones. Real inputs have the weird formatting, typos and edge cases.
2. **Cover the space.** Stratify by category, document type, language, length and difficulty. Include known-hard cases and adversarial ones (injection attempts, empty inputs).
3. **Label carefully.** Domain experts write reference answers or rubrics. Two people labelling the same items tells you how ambiguous the task is.
4. **Start small, grow from failures.** 50–200 good examples beat 5,000 sloppy ones. Every production bug becomes a new test case, so it never comes back.
5. **Version it.** Store the dataset, prompts, model version and scores together, so "v12 scored 91%" is reproducible.
6. **Keep a held-out slice** you don't tune on, so you don't overfit the prompt to the test set.

> **Trap** — Generating your whole evaluation set with the same LLM you're testing. It produces easy, typical examples and shares the model's blind spots. Synthetic data is fine for **adding** coverage (rare categories, adversarial inputs), not as the core.

## Error analysis: look at the data first

The most effective evaluation habit is simple: **read real outputs** before choosing metrics.

1. Pull 50–100 recent traces (input, retrieved context, output).
2. Write a short note on each failure in plain words ("picked the wrong year", "ignored the table", "answered from general knowledge").
3. Group the notes into categories and count them.
4. Fix the biggest category first, and add a metric or check for it.

This tells you **which** metrics matter for your product, instead of tracking twenty generic scores that never change.

## LLM-as-judge, done properly

An LLM judge is a model given the input, the output (and often the context or a reference) and a rubric, asked to score.

| Do | Why |
|---|---|
| **Specific rubric** with examples of each score | "Rate quality 1–10" is noise; "Is every claim supported by the context? Yes/No, then list unsupported claims" is checkable |
| **Binary or 3-point scales** | Judges are inconsistent on fine scales |
| **Reason first, then score** | Asking for the reasoning before the verdict improves consistency (and lets you audit it) |
| **One criterion per judge call** | Separate faithfulness, relevance, tone; mixing them blurs the score |
| **Pairwise comparison** for A vs B | "Which is better, A or B?" is more reliable than two absolute scores |
| **Calibrate against humans** | Label 100 items by hand; measure agreement (% agreement or Cohen's kappa). Only trust the judge where it agrees |
| Use a strong model, ideally a **different family** | Reduces self-preference |

Known judge biases to mention:
- **Position bias**: prefers the first (or second) answer shown. Fix: run both orders.
- **Verbosity bias**: prefers longer answers. Fix: tell it not to, and control for length.
- **Self-preference**: prefers outputs from its own model family.
- **Leniency**: too generous on fluent but wrong answers. Fix: require it to quote evidence.

> **Say it** — "I use LLM-as-judge only for criteria code can't check, like faithfulness to the retrieved context. Each judge gets one criterion, a binary rubric with examples, and must explain before scoring. I validate it against about a hundred human-labelled examples and track agreement, and I swap positions in pairwise comparisons to cancel position bias."

## Frameworks and tools to name

| Tool | Good for |
|---|---|
| **RAGAS** | RAG metrics: faithfulness, answer relevance, context precision and recall; also synthetic test generation |
| **DeepEval** | Pytest-style LLM tests with many built-in metrics (G-Eval, hallucination, RAG, agent metrics); runs in CI |
| **promptfoo** | Config-driven prompt and model comparison, assertions, red-teaming; quick CI gates |
| **OpenAI Evals** / **Inspect** (UK AI Security Institute) | Writing and running evaluation suites; Inspect is popular for agent and safety evals |
| **LangSmith**, **Langfuse**, **Arize Phoenix**, **Braintrust**, **TruLens** | Tracing production calls, building datasets from traces, running experiments and online evaluations, dashboards |
| **MLflow** (LLM evaluation) | Teams already using MLflow for experiment tracking |
| Cloud built-ins: **Amazon Bedrock evaluations**, Vertex AI evaluation, Azure AI Foundry evaluations | Managed model and RAG evaluation inside each cloud |

Public benchmarks (MMLU, GPQA, HumanEval, SWE-bench, LMArena rankings) help shortlist models, but they don't replace your own evaluation: they don't match your task, and some leak into training data. Say: "**Benchmarks pick candidates; my eval set picks the winner.**"

## Evaluation in the delivery pipeline

```flow
title: Evaluation from development to production
d: Change: prompt, model, retrieval, code [client]
o: Offline eval on the versioned dataset
g: Gate: no regression beyond thresholds?
s: Shadow or canary on live traffic
a: A/B test on business metrics
m: Monitor: online judges on samples + user signals [worker]
f: Failures become new test cases
d -> o
o -> g
g -> s : pass
s -> a
a -> m
m -> f
f -> o
```

| Stage | Check |
|---|---|
| **Pull request** | Run the eval set in CI (like unit tests). Block on drops in key metrics, and on format-valid rate below, say, 99% |
| **Shadow / canary** | Run the new version on real traffic without showing users, or for a small %; compare outputs, latency and cost |
| **A/B test** | Measure what the business cares about: task completion, resolution rate, edit rate, retention |
| **Production monitoring** | Sample a % of live traces for an online judge; track thumbs, edits, retries, escalations to humans; alert on drift |
| **Feedback loop** | Bad cases are reviewed, labelled and added to the eval set |

> **From your work** — Before releasing anomaly detection, you measured a missing-data heuristic on **1,395 flagged production groups** and shipped the **conservative** version rather than the higher-coverage one. No forecast-accuracy metric (such as MAPE) was recorded, so don't claim one; if asked how you'd evaluate it, say backtesting on held-out months and tracking the mark-as-normal rate per metric as a false-positive signal.

> **From your work** — Impact-factor matching originally accepted matches at 0.85, and you measured wrong-taxonomy matches above it ("tumble dry" → "air dry" at 0.89, landfill → recycling at 0.91–0.93), which justified raising it to **0.95**. That's error analysis in practice: read real failures, then change the threshold based on evidence.

> **From your work** — Your matching service has a **regression-test launcher that starts a Kubernetes Job**, plus **Prometheus `/metrics`**. Your extraction prompts live in a `prompt_details` table and every result records its **`promptId`**, and your bill pipeline stores a **mismatch reason** when extracted values disagree with the user's record. The natural next step to describe: an evaluation set per prompt, run automatically whenever a prompt row or model changes, with scores stored by `promptId`, and mismatch reasons used as labelled failures.

> **In the wild** — GitHub has described evaluating Copilot changes offline against repositories with real unit tests (does the suggested code make the tests pass?) before running online A/B tests on acceptance rate. The pattern, an automatic correctness check offline plus a user-behaviour metric online, is the one to describe in interviews.

## Bad, good, great: "how would you evaluate a RAG chatbot for HR policies?"

> **Bad** — "We'd try some questions and check the answers look right."

> **Good** — A set of ~200 real employee questions with reference answers and the source policy sections; measure retrieval recall@5 and answer faithfulness and correctness with an LLM judge; run it on every change.

> **Great** — The good answer, plus: split retrieval and generation metrics so you know which half failed; trust the judge only after checking it against HR experts' labels; include questions whose answer **isn't** in the policies (the right behaviour is "I don't know, contact HR") and questions that differ by country; track citation accuracy; add latency and cost per answer; gate releases in CI; sample 2% of production conversations for an online faithfulness judge; and turn every escalation to a human into a new test case.

> **Remember this** —
> - Evals = a versioned dataset + metrics + a scorer, run on every change.
> - Cheapest first: code checks → reference metrics → LLM judge → humans → online signals.
> - RAG: measure **retrieval** (recall@k, MRR) and **generation** (faithfulness, relevance, citations) separately.
> - Build the dataset from real, anonymised traffic; grow it from every failure.
> - LLM judge: one criterion, binary rubric, reason first, calibrated on human labels, position-swapped.
> - Benchmarks shortlist models; your eval set decides.

> **30 seconds** — "I treat evaluation like testing: a versioned dataset of real, labelled examples and metrics run on every prompt or model change in CI. Most checks are deterministic: schema validity, field-level accuracy. For open-ended quality, like faithfulness to retrieved context, I use an LLM judge with a narrow rubric that I've checked against human labels. For RAG I measure retrieval and generation separately. In production I sample traces for online scoring and track user signals like edits and escalations, and every failure becomes a new test case."

## Practice

<details class="q"><summary>Your LLM judge says the new prompt is 15% better, but users complain more. What might be wrong?</summary>

The judge may not measure what users care about (it rewards longer, more polished answers: verbosity bias), it may not be calibrated against human labels, the eval set may not represent real traffic (easier or older questions), or the new prompt is slower or more expensive. Check judge-human agreement, compare the eval set's distribution with recent traffic, read the complaints and the failing traces, and add those cases to the set.
</details>

<details class="q"><summary>How many examples do you need in an evaluation set?</summary>

Enough to detect the differences you care about. With 100 examples, one example is a 1% step, and random variation is several percent, so you can only trust large differences. Start with 50–200 high-quality, diverse examples to catch big regressions, and grow toward several hundred to a few thousand for important features, stratified so each category has enough examples to be measured on its own.
</details>

<details class="q"><summary>Retrieval recall@5 is 95% but answers are still often wrong. Where do you look?</summary>

Generation: the right chunk is retrieved but the model ignores it, mixes in its own knowledge, or gets confused by the other four chunks. Measure faithfulness; check if the relevant chunk is buried in the middle of a long context; try fewer, re-ranked chunks; tighten the instruction to answer only from context with citations; and check that chunks contain enough surrounding information (a table without its header, for example).
</details>

<details class="q"><summary>How do you evaluate an agent that books meetings?</summary>

By final state, not by text: in a sandbox calendar, check the right meeting exists at the right time with the right attendees, nothing else was changed, and confirmation was asked before writing. Also track tool-call accuracy, number of steps, cost and latency per task, and safety cases (a request to book on someone else's behalf without permission should be refused). Run each scenario several times, since agents are non-deterministic, and report the success rate.
</details>

<details class="q"><summary>Why are BLEU and ROUGE poor metrics for chatbot answers?</summary>

They count overlapping words with a reference answer. A correct answer phrased differently scores low, and a fluent answer that copies the reference's words but changes one crucial number scores high. They're acceptable for tasks with a narrow set of correct wordings (some translation and summarisation benchmarks), but for LLM answers, use correctness and faithfulness judgements or semantic similarity.
</details>

## Traps

- "It looked good in testing" as the evaluation strategy.
- One overall quality score that hides which part failed.
- An eval set entirely generated by the model under test.
- Trusting an LLM judge you never checked against humans.
- Tuning the prompt until the test set passes, with no held-out slice.
- Only offline metrics, never looking at production traces or user signals.
- Ignoring latency and cost in "better".

## Learn more

- [LLMs in production](#ai-05-llm-production), [Embeddings and RAG](#ai-03-embeddings-rag), [Improving accuracy](#ai-11-accuracy-tokens-latency), [Scalable RAG](#ai-12-scalable-rag).
- The RAGAS, DeepEval and promptfoo documentation; Hamel Husain's writing on LLM evals and error analysis; Andrej Karpathy's "Deep Dive into LLMs like ChatGPT" on why models hallucinate.
