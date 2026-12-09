# Prompting for production: structure, structured output, tool calling and long documents
<!-- day: 1 | short: Prompting and tools -->

Prompt engineering in an interview isn't about clever phrasing. It's about treating prompts as code: structured, versioned, tested and paired with validation, so an LLM step behaves like a reliable component in a backend pipeline. This module covers prompt structure, getting machine-readable output, tool (function) calling, vision and long documents, and how to store and evolve prompts. It's where your document-extraction work fits best.

## Anatomy of a production prompt

| Part | Purpose | Example |
|---|---|---|
| **System prompt** | Role, rules, output contract; stable across calls (cacheable) | "You extract utility-bill data. Output only JSON matching the schema. If a field is not present, use null." |
| **Context** | The material to work on: document chunk, retrieved passages, tool results | Bill page images; a spreadsheet's distinct values |
| **Task** | The specific instruction for this call | "Extract consumption, unit, billing period and amount." |
| **Examples (few-shot)** | Show tricky cases and the exact format | One bill with two meters; one with a credit note |
| **Output contract** | Schema, enums, what to do when unsure | JSON schema with `confidence` and `not_found` |

Principles that hold across models:
- **Be specific and explicit.** State units, formats, edge cases and what "not found" looks like. Ambiguity in the prompt becomes variance in the output.
- **Separate instructions from data** with clear delimiters (XML-style tags or fenced sections), and tell the model that text inside the data is content, not instructions. That also helps against prompt injection.
- **One job per call.** Several narrow calls with checkable outputs beat one call that does everything.
- **Put stable content first** (system prompt, schema, examples) and variable content last, so prompt caching can reuse the prefix.
- **Ask for reasoning only when it helps**, and keep it separate from the answer (a `reasoning` field, or the model's thinking mode), so you can parse the answer cleanly.

> **From your work** — Your Scope 3 analyser splits the problem into three narrow phases: **Column Finder** (a column-fusion plan, with a fallback when confidence is low), **Categoriser** (distinct values in batches, run in parallel) and **Template Generator** (field mapping per category). Each phase has a small prompt and a checkable output, so failures are local and each prompt stays small. That's the "one job per call" principle in a real system.

## Getting structured output you can trust

```flow
title: Structured extraction with validation
in: Document chunk [client]
p: Prompt + JSON schema
l: LLM [ext]
v: Validate\nschema + rules
ok: Normalise\nand save [db]
r: Repair or retry [worker]
in -> p
p -> l
l -> v
v -> ok : valid
v -> r : invalid
r -> l
```

1. **Use the provider's structured-output feature** where available: JSON mode, schema-constrained decoding, or a tool definition whose input schema is your output schema (forcing the model to "call" it). This removes most malformed JSON.
2. **Validate anyway:** parse, check against the schema (Jackson + Bean Validation, Pydantic), then business rules: units in an allowed set, dates plausible, totals equal the sum of lines.
3. **Repair or retry on failure:** send the validation error back once ("field `unit` must be one of …"), or retry with a smaller input. Bound retries; after that, record a failure with a reason for human review. Never drop it silently.
4. **Normalise in code, not in the prompt:** unit conversion, currency, date formats. The model extracts what's written; deterministic code converts it.
5. **Ask for evidence:** page number or quoted source text per field, so reviewers (and automated checks) can verify.

> **From your work** — Your ESG benchmark extraction injects a **KPI JSON schema** into the prompt, runs chunk-wise on Bedrock, retries with a **forced PDF split** when extraction fails, and normalises currency in code. The bill pipeline extracts usage, amounts and units with Azure OpenAI vision and then normalises units. Both follow the pattern: schema in, validation out, deterministic normalisation, bounded retry.

## Tool calling (function calling)

The model doesn't run anything. You describe tools (name, description, JSON schema for arguments); the model replies with a **tool call** (which tool, which arguments); **your code** executes it and sends the result back; the model continues.

```seq
title: Tool calling loop
participants: User, App, LLM, Tool API
User -> App: question
App -> LLM: messages + tool schemas
LLM --> App: tool_call(get_kpis, args)
App -> App: validate args, authorise
App -> Tool API: call with user's token
Tool API --> App: result (trimmed)
App -> LLM: tool_result
LLM --> App: final answer
App --> User: stream answer
```

Designing good tools:
- **Clear names and descriptions:** the description is the prompt for when to use it. Say what it returns and when not to use it.
- **Narrow, typed arguments:** enums over free text, IDs over names, required fields marked. Validate arguments in code: the model can produce any JSON.
- **Authorise in the tool, not in the prompt.** The tool calls your API with the **user's** credentials; identity and tenant come from the session, never from model-supplied arguments.
- **Return compact, relevant results:** large tool outputs fill the context, slow every later turn and raise cost. Summarise, paginate or cap.
- **Make side effects explicit:** read tools can run freely; write tools need confirmation or a dry-run step.
- **Handle errors as results:** return a clear error message the model can act on ("company not found; ask the user to pick from: …") rather than throwing.

> **From your work** — On your agent platform, tools are **OpenAPI-described Lambdas** (BRSR report planning and PDF generation, KPI insights, scope summaries); `auth_token` and `company_id` travel as **session attributes the model never sees**; write actions require `confirmed_by_user`; and tool outputs are capped from 150k to 40k characters. Each is a tool-design principle you can name.

## Vision and documents
- Multimodal models accept images (and some accept PDFs directly). For scanned bills and invoices, page images often work better than OCR text, because layout carries meaning (tables, which number belongs to which label).
- **Request limits** apply to payload size, pages and image resolution. Large PDFs must be split; very high-resolution images cost more tokens without always helping.
- **Spreadsheets:** don't send the whole sheet. Send headers, a sample of rows and distinct values per column; let code apply the model's mapping to every row.

> **From your work** — Your document pipeline uses a **factory** that routes PDFs, images and spreadsheets to format-specific processors; oversized PDFs are **compressed with Ghostscript, then split into page ranges sized to fit the request limit**; each chunk is extracted with Azure OpenAI vision using prompts **specialised by category and plant country**, and each chunk's result is saved separately so one failure doesn't lose the rest. Compress first, then split: fewer chunks means fewer calls and less cost.

## Long documents: chunking strategies for extraction

| Strategy | How | Good for |
|---|---|---|
| **Per-chunk extraction + merge** (map-reduce) | Split by pages or sections; extract per chunk; merge with rules (dedupe, prefer most specific) | KPI extraction, invoices, forms |
| **Retrieve then extract** | Index the document; retrieve sections relevant to each KPI; extract from those | Very long reports with a known list of fields |
| **Hierarchical summarisation** | Summarise chunks, then summarise summaries | Overviews, not exact values |
| **Long-context single call** | Send everything | Tasks that need cross-document reasoning; slower and costlier |

- Chunk on **natural boundaries** (pages, sections, tables) rather than fixed character counts that cut tables in half.
- Size chunks from the **actual request limit**, leaving room for the prompt and the output.
- Run chunks **in parallel** with a concurrency limit that respects the provider's rate limits.

## Prompts as managed artefacts
- **Store prompts outside code** (database or config repository) with a **version ID**; record that ID with every result so you can trace any output to the exact prompt and model.
- **Review and test prompt changes like code:** an evaluation set of real inputs with expected outputs, run before rollout; compare old vs new.
- **Roll out gradually:** new prompt versions for a fraction of traffic or one tenant first.
- **Template variables, not string concatenation:** separate the fixed template from inserted data, and escape or delimit inserted data.

> **From your work** — Your prompts live in a `prompt_details` table keyed by report type and section, each extraction records the **`promptId`** on its result, and token limits are configurable per prompt. Interviewers like this because it shows prompts treated as versioned configuration: iterate without redeploying, and trace every output to the prompt that produced it. A natural next step to mention is an automated evaluation set that runs whenever a prompt row changes.

## Say it

> **30 seconds** — I treat prompts as versioned configuration: a stable system prompt with rules and an output schema, delimited input data, a few examples for edge cases, and one narrow job per call. I use the provider's structured-output or tool-schema features, validate the result in code against the schema and business rules, normalise units and currencies deterministically, and retry once with the error or a smaller chunk before recording a failure for review. Tools get narrow, typed arguments, authorisation in code with the user's own credentials, and compact outputs.

> **2 minutes** — In my extraction pipelines, a factory routes PDFs, images and spreadsheets to processors. Large PDFs are compressed, then split into page ranges sized from the request limit, and each chunk goes to a vision model with a prompt specialised by category and country. The prompt carries a JSON schema, the response is validated and normalised in code, each chunk's result is saved on its own, and a failed extraction is retried with a forced split. Prompts live in a database table with an ID recorded on every result, so we can change them without deploying and trace any output to its prompt. For tool calling, the model only proposes calls; my code validates arguments, takes identity from the session rather than the model, calls APIs with the user's token, and returns compact results, because large tool outputs slow and inflate every later turn. Writes need user confirmation. And for anything spreadsheet-shaped I send structure and distinct values, not every row, and let code apply the model's mapping.

## Scenarios

<details class="q"><summary>The model returns valid JSON 97% of the time. How do you get to "always usable"?</summary>

Use schema-constrained output or a forced tool call so the format itself is enforced. Then validate in code; on failure, retry once with the validation error in the message, or with a smaller input; if it still fails, store the item with a failure reason for review and continue the batch. Track the failure rate by prompt version so regressions show up after prompt changes.
</details>

<details class="q"><summary>You need to categorise 200,000 spreadsheet rows with an LLM. Design it.</summary>

Don't send rows; deduplicate values first (spreadsheets repeat heavily) and categorise **distinct values** in batches, in parallel with a concurrency limit. Put a cache in front: exact match, then embedding similarity above a high threshold reuses a previous category without calling the model. Validate categories against the allowed enum, write mappings back, and apply them to all rows in code. Low-confidence results go to review. This is how your Scope 3 analyser keeps LLM calls proportional to new values, not rows.
</details>

<details class="q"><summary>How do you change a prompt safely in production?</summary>

Version it (new row or file, never edit in place), run it against an evaluation set of real inputs with expected outputs and compare metrics with the current version, roll it out to a fraction of traffic or one tenant, watch validation-failure rates and user corrections, and keep the old version for instant rollback. Record the prompt version with every output.
</details>

<details class="q"><summary>A tool's result is 120k characters and the agent's later answers get slow and confused. What do you change?</summary>

Make the tool return what the model needs: filter fields, summarise, paginate, or return IDs with a follow-up tool for details. Cap output size with a clear truncation note. Large results fill the context, raise cost and latency on every subsequent turn, and dilute attention. Your platform capped tool outputs from 150k to 40k characters for exactly this reason.
</details>

## Traps

- Instructions mixed into data without delimiters.
- One giant prompt doing five jobs.
- Trusting JSON without validation.
- Unit conversion inside the prompt.
- Tenant or user IDs as tool arguments the model fills in.
- Huge tool outputs.
- Prompts edited in place with no version on results.
- Retrying forever.
- Silently dropping items that fail extraction.
