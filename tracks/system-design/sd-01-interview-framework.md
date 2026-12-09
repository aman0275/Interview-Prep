# How the system design interview works, and how to run it
<!-- day: 2 | short: Interview framework -->

Yesterday you watched a system grow one pain at a time. Today you'll learn how to turn that into a 45-minute conversation with an interviewer. You don't need any new technology for this. It's a **routine**: four phases you'll repeat in every design for the rest of this track, until they're automatic.

This track sits alongside the **System design playbook** in the core track ([open it](#24-system-design)), which has four worked designs drawn from your own work. Here the focus is breadth and repetition: the same routine, applied to 20+ problems.

## A tale of two candidates

Two engineers get the same prompt: "Design a photo-sharing app."

**Candidate A** says "Sure!" and draws a big diagram straight away: API gateway, Kafka, Cassandra, Redis, Elasticsearch, Kubernetes. It looks impressive. Then the interviewer asks, "Why Cassandra?" and the answer is "It scales well." "How many users are we designing for?" Silence. Ten minutes later the interviewer asks how the feed is built, and the candidate discovers that their design never stored who follows whom.

**Candidate B** says, "Let me make sure I build the right thing first," and spends five minutes on what the app must do, how big it is, and what matters most (feeds must load fast; a few seconds of staleness is fine). Then they sketch one server and one database, and say, "With 100 million users reading feeds, this breaks on reads first, so I'll add a cache…" Each box arrives with a reason. With twenty minutes left they say, "The hard part is building feeds for users who follow celebrities. Can I go deep on that?"

Candidate B didn't know more technology than A. They had a **routine**, and every choice was tied to a requirement. That's what gets the senior offer.

> **Remember this** — The interviewer is grading **how you think**, not whether your diagram matches theirs. There is no single right answer, only well-reasoned and poorly reasoned ones.

## What the interviewer is scoring

| Signal | What they look for | What it sounds like |
|---|---|---|
| **Problem navigation** | You turn a vague prompt into something buildable | "Let me confirm what's in scope before I draw anything." |
| **Solution design** | A working design, end to end, with sensible parts | "A request goes from the client, through the gateway, to…" |
| **Trade-off reasoning** | You name alternatives and say why you chose one | "I'd pick Cassandra over Postgres here because writes dominate and we never join." |
| **Depth** | You go deep on the hardest part without hand-waving | "Here's exactly how the seat hold expires and why two users can't get the same seat." |
| **Operational maturity** | Failure modes, monitoring, rollout, cost | "If the cache cluster dies, the DB sees 20× load, so we need request coalescing." |
| **Communication** | Structured, collaborative, checks in | "I'd like to go deep on fan-out next. Does that match what you want to see?" |

### What changes with seniority

| Level | Expected to | Typical miss |
|---|---|---|
| **Mid (SDE-2)** | Produce a working high-level design with standard parts; know caching, load balancing, SQL vs NoSQL | Doesn't explain trade-offs; needs prompting to go deeper |
| **Senior (5+ years)** | **Drive** the whole conversation; pick the 2–3 hard problems unprompted and solve them in depth; reason about failure, consistency, cost; back choices with numbers | Spends 20 minutes on boilerplate and never reaches the hard part |
| **Staff** | All of the above, plus migrations, multi-team ownership, build vs buy, a 3-year roadmap | |

> **Rule of thumb** — A senior candidate is judged mostly on the **deep dives**. Get through requirements, API and the high-level picture in about 15 minutes, so 20+ minutes remain for depth.

### Two kinds of question
- **Product design** ("Design Instagram", "Design Uber"): user-facing features, APIs, data, and the read and write paths at scale.
- **Infrastructure design** ("Design a rate limiter", "Design Kafka", "Design a distributed cache"): one building block, designed from the inside. Fewer features, more internals: partitioning, replication, consistency, failure handling.

Senior interviews mix both. Your background (event pipelines, autoscaling, Kafka/SQS, Postgres at 187 GB) makes infrastructure questions a strength, so practise product questions more.

## The routine: four phases

Most published frameworks have five to seven steps. They all boil down to four phases, which are easier to remember under pressure:

| Phase | Time | You produce | The question it answers |
|---|---|---|---|
| **1. Understand** | 5–8 min | Features in and out of scope, the qualities that matter, key numbers | *What are we building, and what's hard about it?* |
| **2. Shape** | ~5 min | Core entities and the API | *What are the nouns and the verbs?* |
| **3. Design** | 10–15 min | A diagram grown from simple, with one write and one read traced through it | *How does it work end to end?* |
| **4. Deepen** | 15–20 min | The 2–3 hardest problems, solved properly; then a 2-minute wrap-up | *Where does it break, and how do we fix it?* |

> **Analogy** — It's how an architect works with a client. First they listen (how many people live here, what matters most). Then they agree the rooms (the nouns) and how people move between them (the verbs). Then they sketch the floor plan. Only then do they engineer the hard parts: the cantilevered balcony, the plumbing stack. Nobody starts with the balcony.

Let's walk through each phase with a running example: **"Design a URL shortener"** (like bit.ly: you give it a long link, it gives you a short one, and the short one redirects).

## Phase 1. Understand (5–8 minutes)

The aim is a short written list on the whiteboard that you and the interviewer agree on. Ask a few questions, then **state assumptions** so they can correct you.

### Features: what's in, what's out
Pick the 3–5 core features. Say clearly what you're leaving out, which shows judgement rather than ignorance.

For the URL shortener:
- In: create a short link from a long one; redirect a short link to the long one; optional custom alias; optional expiry.
- Out (say it): user accounts, analytics dashboards, link editing. "I'll leave those out unless you'd like them."

### Qualities: what makes this hard
These are the **non-functional requirements**: not *what* it does but *how well*. They drive the architecture far more than the features. Run down this checklist in your head and say only the ones that matter:

| Quality | Question to ask | Why it changes the design |
|---|---|---|
| **Scale** | How many users? Requests per second? Data volume? | One database vs sharding; caching tiers |
| **Read/write ratio** | Read-heavy (feeds, redirects) or write-heavy (logs, metrics, chat)? | Caches and replicas vs write-optimised stores and queues |
| **Latency** | What's acceptable at p99 (the slowest 1%)? | Sync vs async paths; precomputing |
| **Consistency** | Is stale data OK? For how long? | Strong vs eventual; where you need transactions |
| **Availability** | What happens if it's down for 5 minutes? | Multi-AZ vs multi-region; graceful degradation |
| **Durability** | Can we ever lose data? | Replication, acknowledgements, backups |
| **Ordering** | Must events stay in order? Per what? | Partition keys, sequence numbers |
| **Security / compliance** | PII? Payments? Data residency? | Encryption, audit, region pinning |

For the URL shortener, the ones that matter: **very read-heavy** (a link is created once and clicked many times, say 100:1), **redirects must be fast** (under 50 ms, they sit in front of every click), **highly available** (a broken short link breaks someone's campaign), and **short codes must be unique**.

### Numbers: only the ones that change a decision
Quick arithmetic (Day 7 has a whole module on this). For example: "100 million new links a month is about 40 writes a second; at 100:1, about 4,000 redirects a second, maybe 20,000 at peak. That's comfortably cacheable, and five years of links at 500 bytes each is about 3 TB, which fits in a single well-chosen store." Two sentences, two decisions justified.

> **Trap** — Asking twenty questions and designing nothing. Ask the four or five that change the design, then commit: "I'll assume 100M links a month, 100:1 reads to writes, and redirects under 50 ms."

> **Rule of thumb** — If the interviewer says "you decide", that's not a trick. Pick reasonable numbers, say them out loud, and move on.

## Phase 2. Shape: entities and API (about 5 minutes)

### Core entities
The nouns of the system and, crucially, **how they're accessed**. Access patterns decide storage, so they matter more than a full schema.

- `Link`: short code, long URL, creator, created at, expires at.
- Access patterns: look up a link **by short code** (constantly); create a link (occasionally).

"One lookup by key, on a huge read volume, with no joins" already suggests a key-value store or a simple indexed table plus a cache. You've made a design decision before drawing a box.

### API
The verbs. Writing them forces clarity about what the system does.

```http
POST /v1/links            {long_url, custom_alias?, expires_at?}   -> 201 {short_url}
GET  /{code}                                                       -> 302 Location: long_url
```

Mention, briefly, the things a senior engineer always thinks about: authentication (a token in a header), **idempotency keys** on writes that create things or move money, **cursor pagination** for any list (not page numbers), and rate limiting.

## Phase 3. Design: grow it from simple (10–15 minutes)

This is where Day 1's story pays off. Don't draw the final architecture. Grow it:

1. **Simplest version in one sentence.** "A service with two endpoints, backed by one database table keyed by short code."
2. **Walk a request through it.** "On `POST`, generate a code, insert the row, return the short URL. On `GET /abc123`, look up the code, return a 302 redirect."
3. **Ask what breaks first, given the numbers.** "At 20k redirects a second, reads break first, and redirect latency matters."
4. **Add the fix, name its cost.** "I'll put a cache in front. Links rarely change, so staleness is a non-issue; the cost is memory, and I'll cache the hot 20%."
5. **Repeat** until the requirements are met.

```flow
title: URL shortener after phase 3
dir: LR
client: Browser [client]
lb: Load balancer [lb]
api: Link service
cache: Cache [cache]
db: Links table [db]
client -> lb : GET /abc123
lb -> api
api -> cache : lookup code
api -> db : on miss
```

### How to draw the diagram
- **Left to right in request order:** clients → edge (DNS, CDN, load balancer, gateway) → services → data stores. Background work hangs underneath, connected through queues.
- **Separate read and write paths** when they differ (at scale they usually do).
- **Label the arrows** with what flows: "POST /upload", "OrderCreated event", "cache miss".
- **Dash the async arrows**, because that's where the consistency questions come from.
- **Number the steps** when you walk a flow: "1. upload to S3 via a presigned URL, 2. S3 event to the queue…"

Most product designs end up close to this skeleton. Don't draw it from memory; grow into it.

```flow
title: Where most product designs end up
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

## Phase 4. Deepen (15–20 minutes, then a 2-minute wrap-up)

Now pick the **2–3 hardest problems** and solve them properly. Either the interviewer chooses, or you propose: "The interesting parts are generating unique short codes without a bottleneck, and keeping redirects fast and available. I'd like to go deep on those. Does that work?"

### Present each deep dive as a ladder
For each problem, show the options in order: a simple one, its flaw, a better one, its flaw, then the one you'd build. This is the most convincing way to show depth, because it proves you know *why* the final answer is right.

> **Bad** — **Hash the long URL** and take the first 7 characters. Simple, but two different URLs can collide on the same 7 characters, so you need a check-and-retry loop on every write.

> **Good** — **One global counter**, encoded in base62 (`0-9a-zA-Z`): every new link gets the next number, so codes never collide. But one counter is a single point of failure and a bottleneck, and sequential codes let anyone enumerate every link.

> **Great** — **Ranges of IDs handed out in blocks.** A coordinator (or a database sequence) gives each server a block of, say, 1,000 numbers; the server hands them out from memory with no coordination per request. If a server dies, it loses at most part of a block, which is harmless. Shuffle or encode the numbers if guessable codes are a concern.

### Typical deep-dive topics
- Scaling the hottest path (fan-out, hot keys, read amplification)
- Consistency and concurrency (double booking, idempotent payments, ordering)
- Failure handling (what if X is down: retries, dead-letter queues, degradation)
- Data partitioning and growth (shard key, rebalancing, archiving)

### Wrap-up (about 2 minutes)
Summarise the design in three sentences, then cover the operator's view: the biggest remaining bottleneck, what you'd monitor (3–4 metrics you'd alert on), what breaks at 10× scale, and roughly what drives the cost.

> **From your work** — Your strongest stories map to common deep dives: back-pressure and lag-based autoscaling (A5, A6) for "handle a 10× spike"; the partitioned 82M-row table and composite index for "the query got slow"; the translation service's Redis → DB → LLM resolver chain for "add a cache"; and the silent data-loss root cause (14 uploads, 6 customers) for "how do you make failures visible".

## The senior habits

These are what turn a decent answer into a strong one. Notice that none of them is "know more technologies".

1. **Name the requirement that drives the design.** "The hard part of this system is the write rate, not the reads."
2. **Quantify.** "1B messages a day is about 12k a second on average, maybe 50k at peak, so one Postgres primary won't take the writes."
3. **Start simple, then evolve.** Show the one-server version in a sentence, then say what breaks first. This proves you don't over-engineer.
4. **Name the trade-off every time.** "Fan-out on write makes reads fast but makes celebrity posts expensive, so I'd go hybrid."
5. **Design for failure.** For each part, ask "what if it's slow or down?" and say what happens.
6. **Go deep without being asked.** Pick the hardest part and solve it with specifics: data structures, keys, TTLs, numbers.
7. **Operate it.** Metrics, alerts, rollout (canary), migrations and cost. Production experience shows here.
8. **Use your experience.** "I've run something like this: our ingestion pipeline used Kafka lag to drive KEDA autoscaling" is worth more than any textbook phrase.

## Phrases that work

You'll be nervous. Having ready-made sentences frees your head for the actual design.

| Moment | Say |
|---|---|
| Opening | "Let me spend a few minutes on requirements and scale, then sketch the API and a simple design, and we can pick the parts to go deep on." |
| Committing to an assumption | "I'll assume X. If that's wrong, the main thing that changes is Y." |
| Choosing | "Two options: A and B. A is simpler, but B handles our write rate. Given 50k writes a second, I'll go with B." |
| Adding a box | "This breaks first on reads, so I'll add a cache. The cost is staleness, which is fine here because…" |
| Checking in | "Before I go further, is this the direction you want, or would you rather I go deep on storage?" |
| Not knowing something | "I haven't used Spanner in production, but the property I need is consistent transactions across regions, and here's how I'd get that with what I know." |
| Being challenged | "Good point. My reason was X. If Y matters more, I'd switch to Z, and the cost would be…" |
| Running out of time | "Given time, let me summarise the remaining risks rather than design them in detail." |

## Say it

> **30 seconds** — I run a design interview in four phases. First I understand the problem: the core features, what's out of scope, and the qualities that drive the design, like scale, latency and consistency, with a few numbers. Then I shape it with the core entities and API. Then I design it, starting from the simplest version and adding pieces only when the requirements say something breaks, naming the cost of each. That takes about fifteen minutes, so most of the time goes to deep dives on the two or three hardest problems, where I walk from a simple option to the one I'd build.

> **2 minutes** — I start by turning the prompt into three to five functional requirements and saying what's out of scope. Then the non-functional ones that actually drive the design: scale, read/write ratio, latency, consistency, availability and durability. I state assumptions out loud so the interviewer can correct them, and I do quick arithmetic only where it changes a decision, like peak requests a second or storage per year. Next I list the core entities with their access patterns, because access patterns decide storage, and a small API. For the design, I start with one service and one database, walk a write and a read through it, then use the numbers to say what breaks first and fix that, naming the trade-off each time: a cache costs staleness, a queue costs immediacy, sharding costs cross-shard queries. I aim to finish that in about fifteen minutes. Then I go deep on the hardest problems, like fan-out, hot keys, double booking or idempotent payments, presenting a simple approach, its flaw, and the design I'd build, with specifics like keys, TTLs and failure handling. I close with bottlenecks, what I'd monitor, and what changes at 10× scale, and I check in with the interviewer throughout about where they want depth.

## Practice

<details class="q"><summary>The interviewer says "Design Twitter" and stops talking. What are your first two minutes?</summary>

Scope out loud: "Core features: post a tweet, follow users, read a home timeline. I'll leave out search, DMs and trends unless you want them." Then the qualities: "I'll assume 200M daily users, read-heavy, timelines can be a few seconds stale, posting must be durable, and the timeline should load in under 200 ms at p99." Ask one or two questions that change the design: "Do we need to support accounts with tens of millions of followers?" (yes → a hybrid fan-out deep dive). Then: "I'll sketch the entities and API, grow a design, then go deep on timeline fan-out." That's a senior opening: scoped, quantified, with the deep dive already chosen.
</details>

<details class="q"><summary>You've spent 25 minutes and you're still on the high-level design. How do you recover?</summary>

Say so and change gear: "I want to make sure we get to the interesting parts. Let me summarise the design in one sentence and go deep on the two hardest problems." Pick them (for example, the write path under peak load and the counter's consistency), solve them concretely, and leave the rest as a list of "things I'd also address". Interviewers reward noticing time pressure; they penalise never reaching depth.
</details>

<details class="q"><summary>The interviewer challenges your database choice: "Why not just use Postgres?" How do you respond?</summary>

Don't get defensive and don't instantly switch. Restate the requirement that drove the choice and compare honestly: "Postgres would be my default. I moved away from it because we estimated 80k writes a second of append-only messages, read only by conversation and time. One Postgres primary won't take that without sharding, and once I'm sharding by hand, Cassandra gives me partitioning, replication and fast appends out of the box. If the write rate were 5k a second, I'd keep Postgres." This shows the choice comes from numbers and that you know the default.
</details>

<details class="q"><summary>You don't know how a technology the interviewer mentions works inside. What do you do?</summary>

Be honest and reason from first principles: "I haven't used it, but if it's a log-structured store, writes are sequential and fast and reads may touch several files, so I'd expect compaction to matter. Is that close?" Interviewers value accurate reasoning and honesty far more than bluffing. Then steer back to the property you need, which you can design around.
</details>

<details class="q"><summary>Why present a deep dive as bad → good → great instead of going straight to the best answer?</summary>

Because the best answer on its own looks memorised, and the interviewer can't tell whether you understand why it's best. Walking the ladder shows the reasoning: you know the simple option, you can name exactly why it fails at this scale, and your final choice fixes that failure. It also gives the interviewer natural points to steer ("what if we didn't need ordering?"), and if time runs out, you've still shown a working answer.
</details>

<details class="q"><summary>The interviewer gives you no numbers and says "you decide." What do you do?</summary>

Pick round, plausible numbers, say them and why, then use them: "Let's say 50 million daily users, each reading 20 times and writing twice a day. That's about 12k reads a second on average, maybe 40k at peak, and 1k writes a second. So reads dominate, and caching is the first lever." The point isn't the exact number; it's that every later choice can be justified against it.
</details>

## Traps

- **Jumping to the diagram** before agreeing requirements. You'll design the wrong thing.
- **Buzzword architecture**: adding Kafka, Kubernetes and microservices without a reason. Every box must earn its place.
- **No numbers**: "it needs to scale" without saying how much. Numbers justify choices.
- **Over-engineering the start**: designing for a billion users when the prompt implied 10,000.
- **Silent thinking**: the interviewer can't grade what you don't say. Narrate.
- **Ignoring failure**: a design that only works when everything is up isn't a senior design.
- **Fighting the interviewer**: if they push you somewhere, they're steering you to what they want to grade.
