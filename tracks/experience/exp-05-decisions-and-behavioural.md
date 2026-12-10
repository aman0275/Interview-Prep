# "Why did you…?": your technical decisions and behavioural stories
<!-- day: 3 | short: Decisions and behavioural -->

After you describe a project, the interviewer picks a decision and asks **why**. Then they ask about you: a mistake, a disagreement, leading others, working with ambiguity. This module prepares both: a bank of your real decisions with the reasoning and the alternative you rejected, and STAR-shaped behavioural stories from your knowledge base.

> **Rule of thumb** — A good "why" answer names **the constraint** that drove the choice. "Because it's best practice" is weak; "because jobs ran one to two hours and Spot gives two minutes' notice" is strong.

## Part 1: your decisions, and why

### Architecture

| Decision | The constraint behind it | Rejected alternative |
|---|---|---|
| A Spring Boot **modular monolith** for the main backend, with separate services where needs differed (Python ML service, SQS-driven LLM pipeline, agents on AgentCore, a separate read API) | Most features shared data and transactions; the extracted services had different runtimes or scaling needs | Microservices for everything: more operational cost without a matching benefit |
| **Python** for the forecasting and matching services | The ML ecosystem (Prophet, HuggingFace, sentence-transformers) is in Python | Re-implementing ML in Java |
| **One AgentCore runtime per agent** | Independent scaling, deployment and IAM per agent | One process hosting all agents |
| **Kafka for the ingestion stream, SQS for jobs** | Batched, ordered, high-volume rows suit a log; discrete jobs suit a queue with retries and DLQs | One technology for both |

### Reliability and data

| Decision | The constraint behind it | Rejected alternative |
|---|---|---|
| **Ack on slot, not after processing** | One-to-two-hour jobs; redelivery risked duplicate accounting rows; reconciliation covers crashes | Ack after processing |
| **Semaphore back-pressure** | Keep the backlog visible as lag for autoscaling and safe for memory | Unbounded in-memory queue |
| **On-demand nodes** for file jobs | Spot's two-minute notice can't cover hour-long jobs | Spot instances |
| **Idempotent recompute** for anomalies, replaying analysts' overrides | Late and corrected uploads change history; human decisions must survive | Incremental updates |
| **Conservative anomaly heuristic** | The higher-coverage option (252 → 819 on 1,395 groups) depended on a guess at timeline edges | Shipping the higher-coverage version |
| **AFTER_COMMIT** async ranking | Ranking must read committed data and shouldn't slow saves | Synchronous ranking, or a plain event listener |
| **JSONB** for impact factors | New methodologies kept arriving; each meant DDL across four services | More columns; EAV |
| **Value-by-value verified migration with rollback** | Published footprints must not change | Spot checks |
| **Parallel run** of the target engine for ~5 months | Compare v1 and v2 on real data before deleting v1 | Big-bang cut-over |

### AI

| Decision | The constraint behind it | Rejected alternative |
|---|---|---|
| **Session attributes** for tenant identity | The model must never see or control whose data is accessed | Putting tenant ids in the prompt |
| **Confirm-before-write** | Agents can misread intent; writes are hard to undo | Letting agents write directly |
| **Prompts in a database** with `promptId` on every result | Iterate without redeploys; trace outputs to prompt versions | Prompts hard-coded |
| **Compress, then split** oversized PDFs | Fewer chunks = fewer calls and less cost | Split immediately |
| **Three narrow phases** in the Scope 3 analyser | Each output is checkable; failures stay local; prompts stay small | One big prompt |
| **Bi-encoder then cross-encoder** | Cheap recall over the whole catalogue, precise ranking on the top-k | Cross-encoder only (too slow) or bi-encoder only (less precise) |
| **Per-category thresholds from evidence** (0.85 → 0.95) | Measured wrong-taxonomy matches above 0.85 | One global threshold |
| **Generate KPI markdown** for the knowledge base | Clean, self-describing, citable chunks | Indexing raw tables |

<details class="q"><summary>"Why not microservices from the start?"</summary>

"Most of our features shared the same data and needed transactions across it, and the team was small, so a well-structured monolith was faster to build and simpler to operate. We extracted services where the need was real: the ML services needed Python and their own scaling, the LLM spreadsheet pipeline was queue-driven and long-running, and the agents needed their own runtimes and permissions. That's the pattern I'd use again: start modular, extract for runtime, scaling or ownership reasons."
</details>

<details class="q"><summary>"Wouldn't Spot instances have saved a lot of money?"</summary>

"Yes, and for short, restartable work I'd use them. Our file jobs ran one to two hours and held messages that had already been acknowledged, so a two-minute Spot interruption would kill jobs mid-way and force reprocessing. On-demand nodes in a dedicated, tainted pool were the safer trade. If jobs were split into checkpointed chunks, Spot would make sense."
</details>

<details class="q"><summary>"Why did you revert your own change?"</summary>

"Because the data said to. In anomaly detection I built a one-sided bound estimation that increased coverage from 252 to 819 groups out of 1,395, but it worked by carrying a bound flat at the edge of a timeline, which is a guess, not a forecast. Shipping more flags that could be wrong would cost analysts' trust, so I reverted it and kept the conservative version. I'd rather say 'insufficient data' than invent a bound."
</details>

## Part 2: behavioural stories (STAR)

Keep each to about two minutes: short Situation and Task, a detailed Action, a measured Result, one line of Learning.

### Hardest bug: silent data loss

- **S**: A customer's February energy data was missing from reports, but the upload said Completed.
- **T**: Find out why and make sure it couldn't happen silently again.
- **A**: Challenged the first assumption (an upload bug). Traced the chain: the emission-factor client turned any failure into an empty list → empty factor map → each row skipped with no failure reason → zero rows and zero failures reported as SUCCESS → approval promoted the empty data. Showed the defect existed before a refactor, so reverting wouldn't help. Wrote a prioritised fix plan.
- **R**: Root cause established for 14 uploads across 6 companies, with a clear remediation plan: record a failure reason at the skip, and stop converting transport errors into "no match".
- **L**: An error must never become an empty result.

### Ownership: anomaly detection end to end

- **S**: Analysts needed to spot unusual plant-level emissions across many companies.
- **T**: Own it from design to production.
- **A**: Wrote the design, estimated it, built the Spring Boot detection service, the Python forecasting endpoint, the streak logic for spikes vs real shifts, idempotent recompute with override replay, a daily cron with consolidated email alerts, the React triage UI and the documentation.
- **R**: A system that explains every flag and keeps analysts' decisions across recomputes; released with the conservative heuristic after measuring on 1,395 flagged groups.
- **L**: Owning the whole path (data, model, UI, alerts) is what makes the output trustworthy.

### A trade-off you made

Use **ack-on-slot vs redelivery**, **on-demand vs Spot**, or **two-sided vs one-sided anomaly bounds**. Each has a clear constraint, a cost you accepted, and what would change your mind.

### A mistake or over-engineering

- **S**: Building supplier-scorecard scoring.
- **A**: You built dependency-aware scoring with a topological sort and cycle fallback, then the next day replaced it with config-driven rule processors once it was clear question dependencies weren't needed for v1.
- **L**: YAGNI: build for the requirement you have; the simpler design shipped faster and was easier to test.

### A large migration

The target engine's **parallel run** (v2 created, run alongside v1 for about five months, v1's 2,068 lines deleted as a separate change); the **JSONB migration** verified value by value with rollback across four services; the **AKS and AWS migrations** with Terraform and separate pre-production and production accounts.

### Leading without a title

- **S**: As the most senior engineer on the team.
- **A**: You ran day-to-day engineering: sprint planning and task assignment, daily stand-ups and Scrum sprints in Jira, code reviews and resolving conflicts, and joining client calls to turn business requirements into technical plans.
- **How to tell it**: pick one concrete moment (a review that caught a real issue, a requirement you clarified with a client) and describe it in detail. Describe the work, not a title.

### Working with AI tools

"I built an AI-agent pipeline that writes, reviews and deploys code, and brought several coding agents into the team's workflow. The way I keep quality: every change is reviewed like any other, I measure before shipping, and I revert when the data disagrees, as with the anomaly-bound change."

### Stories to prepare from memory

Your knowledge base has no documented story for these, so prepare them yourself, with real details, before interviews. Don't improvise them in the room.

| Prompt | Prepare |
|---|---|
| A disagreement with a colleague or manager | One real case: what you disagreed on, how you used data or a prototype, how it was resolved |
| Working with ambiguity | The knowledge base points to Scope 3 in scenario modelling; recall what was unclear and how you made progress |
| Feedback you received and acted on | One specific piece of feedback and what you changed |
| A time you helped someone grow | A review, pairing session or explanation that made a difference |

> **Trap** — Interviewers notice generic behavioural answers ("I always communicate openly"). Specific details (names of the systems, the numbers, what you actually said) make a story believable. If you can't recall specifics for a story, pick a different one.

> **Remember this** —
> - "Why" answers name the constraint and the rejected alternative.
> - Your strongest decisions: ack-on-slot, semaphore back-pressure, on-demand nodes, session-attribute identity, compress-then-split, thresholds from evidence, parallel runs.
> - STAR stories ready: silent data loss, anomaly ownership, DAG → YAGNI, parallel-run migration, leading as the most senior engineer, AI tools with measurement.
> - Prepare the disagreement, ambiguity and feedback stories from memory before interviews.
