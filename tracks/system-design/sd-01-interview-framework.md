# The system design interview: framework and senior signals
<!-- day: 1 | short: Interview framework -->

This track takes you from the building blocks to full designs of the systems interviewers ask about most. It complements the **System design playbook** in the core track ([open it](#24-system-design)), which has four worked designs drawn from your own work. Here the focus is breadth and repetition: one framework, applied to 20+ problems, until the moves are automatic.

How to use it at your pace: each **day** has one or two modules. Days 1–7 are concepts and patterns; days 8–14 are full designs; day 15 is mock interviews. Do the scenarios with the answers hidden, then say the 30-second and 2-minute answers out loud.

## What the interview is really testing

### Understand
A system design interview is an open-ended conversation where you design a large system in about 45 minutes. There's no single right answer. The interviewer is grading **how you think**, not whether you match a reference diagram:

| Signal | What they look for | What it sounds like |
|---|---|---|
| **Problem navigation** | You scope an ambiguous prompt into something buildable | "Let me confirm what's in scope before I draw anything." |
| **Solution design** | A working end-to-end design with sensible components | "A request goes from the client, through the gateway, to…" |
| **Trade-off reasoning** | You name alternatives and say why you chose one | "I'd pick Cassandra over Postgres here because writes dominate and we never join." |
| **Depth** | You can go deep on the hardest part without hand-waving | "Here's exactly how the seat hold expires and why two users can't get the same seat." |
| **Operational maturity** | Failure modes, monitoring, rollout, cost | "If the cache cluster dies, the DB sees 20× load, so we need request coalescing." |
| **Communication** | Structured, collaborative, checks in | "I'd like to go deep on fan-out next. Does that match what you want to see?" |

### Two kinds of questions
- **Product design** ("Design Instagram", "Design Uber"): user-facing features, APIs, data models, read and write paths at scale.
- **Infrastructure design** ("Design a rate limiter", "Design Kafka", "Design a distributed cache"): one building block, designed from the inside. Fewer features, more internals: partitioning, replication, consistency, failure handling.

Senior interviews mix both. Your background (event pipelines, autoscaling, Kafka/SQS, Postgres at 187 GB) makes infrastructure questions a strength. Practise product questions more.

## Expectations by level

| Level | Expected to | Typical miss |
|---|---|---|
| **Mid (SDE-2)** | Produce a working high-level design with standard components; know caching, load balancing, SQL vs NoSQL | Doesn't explain trade-offs; needs prompting to go deeper |
| **Senior (5+ years)** | Drive the whole conversation; pick the 2–3 hard problems unprompted and solve them in depth; reason about failure, consistency, cost; justify every choice with numbers | Spends 20 minutes on boilerplate and never reaches the hard part |
| **Staff** | Everything above, plus organisational and evolution concerns: migrations, multi-team ownership, build vs buy, 3-year roadmap | |

> **Rule of thumb** — A senior candidate is judged mostly on the **deep dives**. Get through requirements, API and the high-level diagram in about 15 minutes so you have 20+ minutes for depth.

## The framework: seven steps in 45 minutes

| Step | Time | Output |
|---|---|---|
| 1. Requirements | ~5 min | 3–5 functional requirements, the non-functional ones that drive the design, stated assumptions |
| 2. Estimates | ~3 min | Peak QPS, storage per year, bandwidth, read/write ratio |
| 3. API | ~4 min | The core endpoints or events |
| 4. Data model | ~3 min | Entities and access patterns |
| 5. High-level design | ~10 min | Diagram, plus one write and one read traced end to end |
| 6. Deep dives | ~15 min | The 2–3 hardest problems solved in detail |
| 7. Wrap-up | ~5 min | Bottlenecks, failures, monitoring, 10× growth, cost |

### Step 1. Requirements (about 5 minutes)
Turn the prompt into a short, written list. Ask, then **state your assumptions** so the interviewer can correct them.

**Functional requirements:** the 3–5 core features. Say explicitly what's out of scope.
- "Users can post photos, follow users, and see a feed of people they follow. Comments, stories and DMs are out of scope unless you want them."

**Non-functional requirements:** the qualities that drive the architecture. Use this checklist:

| Quality | Question to ask | Why it changes the design |
|---|---|---|
| **Scale** | How many users (DAU)? Requests per second? Data volume? | Single DB vs sharding; caching tiers |
| **Read/write ratio** | Read-heavy (feeds, URL redirects) or write-heavy (logs, metrics, chat)? | Caches and replicas vs write-optimised stores and queues |
| **Latency** | What's acceptable at p99? | Synchronous vs async paths; precomputation |
| **Consistency** | Is stale data OK? For how long? | Strong vs eventual; where you need transactions |
| **Availability** | What happens if it's down for 5 minutes? | Multi-AZ vs multi-region; graceful degradation |
| **Durability** | Can we ever lose data? | Replication factor, acks, backups |
| **Ordering** | Do events need ordering? Per what? | Partition keys, sequence numbers |
| **Security / compliance** | PII? Payments? Data residency? | Encryption, audit, region pinning |

> **Trap** — Asking twenty questions and designing nothing. Ask the four or five that change the design, then commit: "I'll assume 100M DAU, read-heavy at 100:1, and eventual consistency for the feed within a few seconds."

### Step 2. Back-of-the-envelope estimates (about 3 minutes)
Size the load, storage and bandwidth so your choices are justified. Day 1's second module drills this. Keep it short: you want orders of magnitude, not precision. Only estimate what affects a decision.

### Step 3. API (about 4 minutes)
Define the core endpoints or events. This forces clarity about what the system does.

```
POST /v1/posts            {caption, media_ids[]}        -> {post_id}
GET  /v1/feed?cursor=...&limit=20                       -> {posts[], next_cursor}
POST /v1/users/{id}/follow                              -> 204
```

Mention: authentication (token in a header), **cursor pagination** rather than offsets, **idempotency keys** on writes that create things or move money, and rate limits.

### Step 4. Data model (about 3 minutes)
List the core entities, their key fields, and **the access patterns** that decide the storage choice. "Posts are read by `post_id` and listed by `author_id` ordered by time" is more useful than a full schema.

### Step 5. High-level design (about 10 minutes)
Draw the boxes and arrows, then **walk one request end to end**: one write path, one read path. Start simple (it should work for 1,000 users) and then evolve it for the scale you estimated. Name real technologies only when you can justify them.

### Step 6. Deep dives (about 15 minutes)
Pick the 2–3 hardest problems in this system and solve them properly. Either the interviewer chooses, or you propose: "The interesting parts here are feed fan-out for celebrities, and keeping the media upload path fast. I'd like to go deep on those." Typical deep-dive topics:
- Scaling the hottest path (fan-out, hot keys, read amplification)
- Consistency and concurrency (double booking, idempotent payments, ordering)
- Failure handling (what if X is down, retries, DLQs, degradation)
- Data partitioning and growth (shard key, rebalancing, archival)

### Step 7. Wrap-up (about 5 minutes)
Summarise the design in three sentences, then cover: bottlenecks and how you'd remove them, monitoring (the 3–4 metrics you'd alert on), what breaks at 10× scale, and what you'd build next.

## How to draw the diagram

- **Left to right in request order:** clients → edge (DNS, CDN, load balancer, gateway) → services → data stores. Async work hangs below, connected through queues.
- **Separate read and write paths** when they differ (they usually do at scale).
- **Label arrows** with what flows: "POST /upload", "OrderCreated event", "cache miss".
- **Mark async edges** clearly (dashed), because that's where consistency questions come from.
- **Number the steps** when walking a flow: "1. upload to S3 via presigned URL, 2. S3 event to the queue…"

A typical first diagram:

```flow
title: A starting skeleton for most product designs
client: Clients [client]
cdn: CDN [lb]
lb: Load balancer [lb]
gw: API gateway\nauth, rate limits [lb]
svcA: Write service
svcB: Read service
cache: Cache [cache]
db: Primary database [db]
q: Queue / log [queue]
wk: Async workers [worker]
obj: Object storage [store]
client -> cdn : static, media
client -> lb : API calls
cdn --> obj : origin fetch
lb -> gw
gw -> svcA : writes
gw -> svcB : reads
svcA -> db
svcA --> q : events
q --> wk
wk -> obj
svcB -> cache
cache -> db : miss
```

## The senior moves

These are what separate a strong senior answer from an average one:

1. **Lead with requirements that matter.** Say which non-functional requirement drives the design: "The hard part of this system is the write rate, not the reads."
2. **Quantify.** "1B messages/day is about 12k/s average, maybe 50k/s peak, so one Postgres primary won't take the writes."
3. **Start simple, then evolve.** Show the single-server version in one sentence, then say what breaks first and fix that. This shows you don't over-engineer.
4. **Name the trade-off every time.** Every choice has a cost. "Fan-out on write makes reads fast but makes celebrity posts expensive, so I'd go hybrid."
5. **Design for failure.** For each component, ask "what if it's slow or down?" and say what happens.
6. **Go deep without being asked.** Pick the hardest part and solve it with specifics: data structures, keys, TTLs, numbers.
7. **Operate it.** Mention metrics, alerts, rollout (canary), migrations and cost. This is where production experience shows.
8. **Use your experience.** "I've run something like this: our ingestion pipeline used Kafka lag to drive KEDA autoscaling" is worth more than any textbook phrase.

> **From your work** — Your strongest stories map to common deep dives: back-pressure and lag-based autoscaling (A5, A6) for "handle a 10× spike"; the partitioned 82M-row table and composite index for "the query got slow"; the translation service's Redis → DB → LLM resolver chain for "add a cache"; and the silent data-loss root cause (14 uploads, 6 customers) for "how do you make failures visible".

## Communication: phrases that work

- Opening: "Let me take a couple of minutes on requirements and scale, then I'll sketch the API and a high-level design, and we can pick the parts to go deep on."
- Committing to an assumption: "I'll assume X. If that's wrong, the main thing that changes is Y."
- Choosing: "Two options here: A and B. A is simpler but B handles our write rate. Given 50k writes/s, I'll go with B."
- Checking in: "Before I go further, is this the direction you want, or would you rather I go deep on storage?"
- Not knowing something: "I haven't used Spanner in production, but the property I need is externally consistent transactions across regions, and here's how I'd get that with what I know."
- Running out of time: "Given time, I'll summarise the remaining risks rather than design them in detail."

## Say it

> **30 seconds** — I run system design interviews in seven steps: requirements, quick estimates, API, data model, a high-level design where I trace one write and one read, then deep dives into the two or three hardest problems, and a wrap-up on bottlenecks, failures and monitoring. I try to finish the high-level design in about fifteen minutes so most of the time goes into depth, and I state a trade-off for every major choice.

> **2 minutes** — I start by turning the prompt into three to five functional requirements and the non-functional ones that drive the design: scale, read/write ratio, latency, consistency, availability and durability. I state assumptions out loud so the interviewer can correct them. Then I do rough numbers: requests per second at peak, storage per year, bandwidth, only to the precision that changes a decision. Next a small API and the core entities with their access patterns, because access patterns decide the storage. The high-level design goes left to right in request order, and I walk one write and one read end to end. I start with something that works for a small scale and evolve it, saying what breaks first. Then the deep dives: I pick the hardest parts, like fan-out, hot keys, double booking or idempotent payments, and solve them with specifics: keys, TTLs, data structures, failure handling. I finish with bottlenecks, what I'd monitor, what changes at 10× and the cost picture. Throughout, I check in with the interviewer about where they want depth.

## Scenarios

<details class="q"><summary>The interviewer says "Design Twitter" and stops talking. What are your first two minutes?</summary>

Scope out loud: "Core features: post a tweet, follow users, read a home timeline. I'll leave out search, DMs and trends unless you want them." Then non-functional: "I'll assume 200M DAU, read-heavy, timelines can be a few seconds stale, posting must be durable, and p99 timeline load under 200 ms." Ask one or two questions that change the design: "Do we need to support accounts with tens of millions of followers?" (yes → hybrid fan-out deep dive). Then: "I'll do quick numbers, an API, and a high-level design, then go deep on timeline fan-out." That's a senior opening: scoped, quantified, with the deep dive already chosen.
</details>

<details class="q"><summary>You've spent 25 minutes and you're still on the high-level design. How do you recover?</summary>

Say so and change gear: "I want to make sure we get to the interesting parts. Let me summarise the design in one sentence and go deep on the two hardest problems." Then pick them (for example, the write path under peak load and the consistency of the counter), solve them concretely, and leave the rest as a list of "things I'd also address". Interviewers reward recognising time pressure; they penalise never reaching depth.
</details>

<details class="q"><summary>The interviewer challenges your database choice: "Why not just use Postgres?" How do you respond?</summary>

Don't get defensive and don't immediately switch. Restate the requirement that drove the choice and compare honestly: "Postgres would be my default. I moved away from it because we estimated 80k writes/s of append-only messages with access only by conversation and time. A single Postgres primary won't take that without sharding, and once I'm sharding manually, Cassandra gives me partitioning, replication and fast appends out of the box. If the write rate were 5k/s, I'd keep Postgres." This shows the choice is driven by numbers and that you know the default.
</details>

<details class="q"><summary>You don't know how a technology the interviewer mentions works internally. What do you do?</summary>

Be honest and reason from first principles: "I haven't used it, but if it's a log-structured store, then writes are sequential and fast, reads may hit several files, so I'd expect compaction to matter. Is that close?" Interviewers value accurate reasoning and honesty far more than bluffing. Then bring the conversation back to the property you need, which you can design around.
</details>

## Traps

- **Jumping to the diagram** before agreeing requirements. You'll design the wrong thing.
- **Buzzword architecture**: adding Kafka, Kubernetes and microservices without a reason. Every box must earn its place.
- **No numbers**: "it needs to scale" without saying how much. Numbers justify choices.
- **Over-engineering the start**: designing for a billion users when the prompt implied 10,000.
- **Silent thinking**: the interviewer can't grade what you don't say. Narrate.
- **Ignoring failure**: a design that only works when everything is up isn't a senior design.
- **Fighting the interviewer**: if they push you somewhere, they're steering you to what they want to grade.
