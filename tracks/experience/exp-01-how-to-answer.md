# How to explain your work and concepts with confidence
<!-- day: 1 | short: How to answer -->

Knowing the material and **showing** you know it are different skills. Interviewers can't see inside your head; they judge the answer you give in the room: is it clear, is it structured, does it go deeper when pushed, is it grounded in things you actually did? This module is about delivery: how to explain any concept so it sounds like understanding rather than a memorised definition, and how to tell your project stories so they land.

> **Story** — Two candidates are asked "what is a circuit breaker?". The first recites: "A circuit breaker is a design pattern that prevents cascading failures by stopping calls to a failing service." Correct, and forgettable. The second says: "It's like the breaker in your house: when something downstream keeps failing, you stop calling it for a while so you don't waste threads and make it worse. It has three states, closed, open and half-open. At my last company a slow downstream service once tied up every thread we had, which is why I put a timeout and a separate pool on every remote call." Same knowledge. The second one shows **why it exists, how it works, and that they've lived it**.

## The four-layer answer for any concept

Use this shape for every "what is X?" or "how does X work?" question. Stop after any layer if the interviewer moves on; go further if they push.

| Layer | Say | Example (consumer lag) |
|---|---|---|
| **1. One-line definition** | What it is, in plain words | "Consumer lag is how far behind the newest message a consumer group is." |
| **2. Why it exists** | The problem it solves | "It's the best measure of whether consumers are keeping up with demand; CPU doesn't show queued work." |
| **3. How it works / trade-offs** | The mechanism and its costs | "It's the log-end offset minus the committed offset per partition. It rises when processing is slower than production." |
| **4. Your experience** | Where you used it and what happened | "We autoscaled on Kafka lag plus SQS depth with KEDA, going from 1 to 7 pods under backlog, because CPU-based scaling missed queued work." |

> **Rule of thumb** — Definition → why → how → my experience. Layer 2 is what separates understanding from memorising; layer 4 is what makes you memorable.

## How to show depth, not just breadth

Interviewers probe by asking "why?" and "what if?" until you run out. Prepare to go **three levels deep** on everything you claim.

| Probe | What they're checking | How to answer |
|---|---|---|
| "Why did you choose X?" | Did you consider alternatives? | Name the alternative you rejected and the specific reason |
| "What if traffic grows 10×?" | Do you know the limits of your design? | Name the first bottleneck and what you'd change |
| "What happens when Y fails?" | Do you think about failure? | Walk through detection, impact, recovery |
| "How did you measure that?" | Are your numbers real? | Say how and where it was measured, and any caveat |
| "What would you do differently?" | Self-awareness and growth | One honest improvement, without trashing your past work |

> **From your work** — A good example of a measurement caveat: the composite index on the 82M-row partitioned table cut a query from 47.4 s to 8.6 s, **measured on pre-production**. Saying "on pre-production" before they ask makes every other number you give more believable.

## The trade-off sentence

Seniority shows most clearly in how you talk about trade-offs. Use this pattern:

> "**I chose A over B because C. The cost is D, which was acceptable because E. If F changed, I'd switch to B.**"

Example from your ingestion pipeline: "I chose on-demand nodes over Spot for the file-processing pool because Spot gives two minutes' notice and our jobs ran one to two hours. The cost is a higher node price, acceptable because a killed job meant reprocessing and delays for customers. If jobs became short and checkpointed, Spot would be the better choice."

## Telling a project story

For "tell me about a project" or "walk me through something you built", use **context → problem → your approach → key decisions → hardest part → results → what's next**. Keep the first pass to about two minutes, then let them steer.

| Part | Aim | Avoid |
|---|---|---|
| Context | One or two sentences: who it was for, what it did | A long company history |
| Problem | Why it mattered and what was hard | Vague goals ("improve the system") |
| Approach | The architecture in a few components | Listing every class |
| Decisions | Two choices with alternatives and reasons | "We just used X" |
| Hardest part | A real difficulty and how you solved it | Pretending everything went smoothly |
| Results | Measured outcomes, with honest caveats | Numbers you can't back up |
| Next | What you'd improve | "Nothing" |

Say "**I**" for what you did. You can mention the team, but the interviewer is assessing you.

## Behavioural answers: STAR, kept short

**Situation** (1–2 sentences) → **Task** (your responsibility) → **Action** (most of the time: what *you* did, step by step) → **Result** (outcome, ideally measured) → **Learning** (one sentence).

> **From your work** — Your best "hardest bug" story in STAR form: **S**: a customer's February energy data was missing from reports, but the upload said Completed. **T**: find out why. **A**: you didn't stop at the first assumption (an upload bug); you traced the chain: the emission-factor client turned any failure into an empty list, so every row was skipped with no failure recorded, and zero rows plus zero failures was reported as SUCCESS. You showed the defect existed before a refactor, and wrote a prioritised fix plan: record a failure reason at the skip, and stop turning transport errors into "no match". **R**: it affected 14 uploads across 6 companies, now with a clear root cause and remediation plan. **L**: never turn a failure into an empty result.

## Handling questions you can't fully answer

| Situation | Say |
|---|---|
| You know part of it | "I know X and Y. I'm less sure about Z; my reasoning would be…" then reason out loud |
| You've never used it | "I haven't used it in production. From what I understand it works like…, which is similar to [something you have used]" |
| You don't know | "I don't know that one. How I'd find out: …" (then move on cleanly) |
| You need a moment | "Let me think about that for a second." Silence for five seconds is fine |
| You misspoke | "Actually, let me correct that…" Correcting yourself looks good, not bad |

> **Trap** — Bluffing. Interviewers ask follow-ups precisely to find the edge of your knowledge. A confident "I haven't worked with that, but here's how I'd approach it" scores far better than a wrong answer delivered confidently.

## Sounding confident

- **Lead with the answer**, then explain. "Yes, I'd use a queue here, because…" not a long build-up.
- **Use numbers** you can stand behind; precise numbers sound real ("143.9 s to 0.16 s").
- **Draw** when explaining systems: boxes and arrows while you talk.
- **Signpost**: "Three things matter here: first… second… third…" Structure sounds confident.
- **Slow down.** Fast speech sounds nervous; pausing between points sounds senior.
- **Check in** after two minutes: "Should I go deeper on the scaling side or the data model?"
- Avoid filler hedges ("I think maybe kind of…"). Say "I'd" and "we chose".

## Your opening: "tell me about yourself"

A 60-second version built from your knowledge base:

> "I'm a backend engineer with about four years of experience across Hashedin by Deloitte and GreenStitch. At Hashedin I built enterprise APIs and front ends for clients including Amazon and Elevance Health, and Deloitte's Carbon Abatement project got me into sustainability analytics. That's why I moved to GreenStitch, where I've built a carbon-accounting platform end to end: Java and Spring Boot services, Kafka- and SQS-driven ingestion with lag-based autoscaling on Kubernetes, PostgreSQL performance work on tables up to 82 million rows, and AI systems: a multi-agent assistant on Amazon Bedrock AgentCore, LLM document extraction, and an emission-factor matching service with NER, embeddings and re-ranking. As the most senior engineer I also led day-to-day engineering: sprint planning, code reviews and client calls. I'm looking for a role where I can keep building reliable backend and AI systems at scale."

Then **tailor the last two sentences** to the role (backend, platform or AI).

> **Trap** — Don't give yourself a title you didn't hold. Describe the work ("as the most senior engineer, I led sprint planning and code reviews") rather than a label.

## A short practice routine

1. Pick one concept a day. Record yourself answering it in four layers in under 90 seconds. Listen back once.
2. Pick one project a week. Tell it in two minutes, then answer five "why" follow-ups written by a friend or an AI.
3. Before each interview, re-read the [project deep dives](#exp-02-project-deep-dives) for the two projects most relevant to the role.

> **Remember this** —
> - Concepts: definition → why it exists → how it works and trade-offs → your experience.
> - Trade-offs: "I chose A over B because C; the cost is D; if F changed, I'd pick B."
> - Projects: context → problem → approach → two decisions → hardest part → measured results → next steps.
> - Be honest about limits and caveats; it makes your strong claims believable.
> - Lead with the answer, signpost, draw, slow down, check in.

## Practice

<details class="q"><summary>Answer in four layers: "What is idempotency?"</summary>

**Definition**: an operation is idempotent if doing it twice has the same effect as doing it once. **Why**: networks fail after a request is processed but before the response arrives, so clients retry; without idempotency, retries create duplicate orders or charges. **How**: a client-supplied idempotency key stored with the result, unique constraints, upserts, or checking a processed-ids table before acting. **Your experience**: your recompute logic for anomaly detection was idempotent: it deleted the results for the range and recomputed, then replayed analysts' "mark as normal" overrides, so running it again never duplicated or lost human decisions.
</details>

<details class="q"><summary>The interviewer asks, "Why didn't you just use exactly-once delivery?" about your Kafka consumer. Answer with the trade-off sentence.</summary>

"Our side effects were writes to PostgreSQL, not Kafka, so Kafka's exactly-once wouldn't cover them. I chose to acknowledge once a processing slot was held, before the long job ran, instead of after, because redelivering one-to-two-hour jobs risked duplicate rows in accounting tables. The cost is that a crash mid-job isn't redelivered automatically, which we covered with a reconciliation cron and a retrigger endpoint. If jobs were short, I'd acknowledge after processing and make the writes idempotent with a durable processed-message table."
</details>

<details class="q"><summary>Asked about a technology you've never used (say, Cassandra), what's a strong answer?</summary>

"I haven't run Cassandra in production. My understanding is it's a wide-column, leaderless store: data is partitioned by a partition key across a ring, replicated to N nodes, with tunable consistency like quorum reads and writes, and an LSM storage engine that's fast for writes. I've worked with partitioning and indexing for query patterns in PostgreSQL on an 82-million-row table, so I'd approach the data model the same way: design the partition key from the main query." Honest, then shows reasoning and transfer.
</details>
