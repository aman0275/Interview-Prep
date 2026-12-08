# Start here: how this programme works

This programme turns what you already know into answers you can say out loud. Every module follows the same eight steps, so you always know where you are:

| Step | What it gives you | Use it for |
|---|---|---|
| **Understand** | The problem the thing solves, in plain words | Your opening line |
| **How it works** | Architecture and internals | The 2-minute answer |
| **In production** | A realistic scenario | Proving you've run it, not just read about it |
| **Say it** | 30-second and 2-minute spoken answers | Rehearse these aloud |
| **Deep dive** | Internals and hard follow-ups | The 10-minute grilling |
| **Compare** | Alternatives and how to choose | "Why not X?" questions |
| **Scenarios** | Engineering problems, answers hidden | Self-testing |
| **Traps** | Misconceptions and what interviewers probe | Avoiding the classic wrong answers |

Look out for the coloured callouts. **30 seconds** and **2 minutes** blocks are scripts to say out loud. **From your work** blocks link the concept to things you built at GreenStitch and Hashedin, because a senior answer that ends with "here's how I did it in production" beats a perfect textbook answer every time.

## The answer ladder: 30 seconds, 2 minutes, 10 minutes

Interviewers rarely want everything at once. They want you to start small and let them pull. Build every answer in three layers:

1. **30 seconds: the problem and the idea.** What problem does it solve, and what is the one core mechanism? Stop there and let them choose where to go.
2. **2 minutes: the architecture.** Name the components, trace one request or message through them, and state the one or two guarantees it gives and what they cost.
3. **10 minutes: the internals and trade-offs.** Failure modes, tuning knobs, the scale limits, the alternatives you'd pick under different requirements, and a production story.

> **Rule of thumb** — After the 30-second version, pause and ask: *"Want me to go deeper into how it works internally, or how I've used it?"* This shows control, and stops you from burning five minutes on the part they don't care about.

### A worked example of the ladder: "What is Kafka?"

> **30 seconds** — Kafka is a distributed, append-only log. Producers write events to topics, which are split into partitions spread across brokers, and consumers read them at their own pace by tracking an offset. Because the data stays on disk after it's read, many independent consumers can read the same stream, and you can replay history. It's the backbone when you need high-throughput event streaming with ordering per key.

> **2 minutes** — Each topic is split into partitions; each partition is an ordered log stored on one leader broker and replicated to followers. A producer hashes the message key to choose a partition, so all events for one key land in order in one partition. Consumers join a consumer group; Kafka gives each partition to exactly one consumer in the group, which is how you scale reads, and also why the partition count caps your parallelism. Consumers commit offsets, so after a crash they resume from the last commit, which gives at-least-once delivery by default. For durability you run replication factor 3 with `acks=all` and `min.insync.replicas=2`, so a write survives a broker loss. The trade-off versus a queue like SQS is that you get replay, ordering and huge throughput, but you have to manage partitions, rebalancing and consumer lag yourself.

The 10-minute version is the whole of the Kafka module.

## How to talk about trade-offs (the senior signal)

Junior answers name a technology. Senior answers name the **requirement** that drove the choice and the **cost** they accepted. Use this sentence shape constantly:

> *"Because we needed **X**, I chose **A** over **B**. That cost us **Y**, which was acceptable because **Z**. If **requirement changed**, I'd switch to **B**."*

Example: *"Because we needed to replay events to rebuild read models, I chose Kafka over SQS. That cost us operational overhead around partitions and consumer lag, which was acceptable because we already had a platform team running MSK. If we only needed simple work distribution, I'd use SQS and not think about it again."*

### The requirement checklist behind every architecture decision

Before choosing anything, ask (out loud, in the interview) about:

- **Scale:** requests or events per second, average and peak; data size; growth.
- **Latency:** p50 and p99 targets; is it user-facing or background?
- **Consistency:** can a reader see stale data? For how long? What breaks if they do?
- **Ordering:** global, per key, or none?
- **Delivery:** can we lose a message? Can we process one twice?
- **Availability:** what's the cost of an hour of downtime? Multi-AZ or multi-region?
- **Durability and retention:** how long do we keep data? Do we need replay or audit?
- **Cost and team:** what can the team operate at 3 a.m.? Managed vs self-hosted?
- **Access patterns:** reads vs writes, point lookups vs scans, query flexibility.

> **Rule of thumb** — If you can't name which of these requirements makes option A better than option B, you don't have a decision yet; you have a preference.

## The four phrases that make you sound senior

1. **"It depends on…, and here's how I'd decide."** Then actually decide. Never stop at "it depends".
2. **"The failure mode I'd worry about is…"** Seniors think about what breaks first.
3. **"I'd measure before I optimise."** Name the metric: p99 latency, consumer lag, CPU throttling, connection-pool wait time.
4. **"In production, what we actually did was…"** Then tell the story, with a number.

## Your story map

Your experience covers a lot of this syllabus already. Know where each story lives:

| Topic | Your story (GreenStitch unless noted) |
|---|---|
| Kafka, backpressure, consumer lag | Scope 3 ingestion: batching producer (per key, 500 or timer flush, GZIP), consumer that blocks polling with a semaphore so backlog shows as lag, ack only after a slot is held, offset-id dedup |
| SQS | Analyser and file-job queues, per-queue concurrency limiter, SQS-triggered workers |
| Autoscaling | KEDA scaling on Kafka lag + SQS depth (≥3 → 7 pods, else 1; 60 s up / 300 s down stabilisation) |
| Karpenter | NodePool on on-demand m6a.large (Spot's 2-minute notice too short for 1–2 h jobs), tainted for batch, `WhenEmptyOrUnderutilized` consolidation |
| Graceful shutdown | `SmartLifecycle` guard: pause listeners → take all permits → drain executor; `terminationGracePeriodSeconds` 7,320 |
| Database performance | 187 GB Postgres; per-row → set-based upsert 143.9 s → 0.16 s; N+1 → batched IN 2,147 → 156 ms; composite index on partitioned table 47.4 s → 8.6 s (preprod) |
| Connection pooling | HikariCP cut from 50 to 20 per pod to fit RDS connection limits |
| Caching | Caffeine (L1) + Redis (L2), Redis pub/sub to tell every pod to reload |
| Distributed locking | Postgres advisory locks so only one pod rebuilds an index |
| Zero-downtime migrations | Flyway with `lock_timeout`, constraints added `NOT VALID` then validated |
| Terraform | nexus across separate preprod and prod AWS accounts; carbon-ledger EKS, ECR, SQS, IRSA |
| Cloud migration | Azure (AKS, Event Hubs, Blob) → AWS (EKS, SQS, S3, RDS) in 2026 |
| Observability | Prometheus (federation), Micrometer, Grafana, failure counters |
| CI/CD | GitHub Actions deploying to EKS and Elastic Beanstalk (Jenkins at Hashedin) |
| Enterprise delivery | Hashedin: Spring Boot microservices for Amazon eInvoicing and Elevance Health |

> **Trap** — Your Kafka ran on **Azure Event Hubs through its Kafka-compatible endpoint**, not Apache Kafka brokers you operated. Say so plainly if asked: *"We used the Kafka protocol on Azure Event Hubs, so I owned producers, consumers, partitions and lag, but not broker operations."* Then show you know broker internals anyway. Honesty here builds trust for everything else you say.

## A four-week study plan

Plan for about 2 hours on weekdays and 4 on weekends. Mark modules complete as you go; the route map at the top tracks your progress.

| Week | Focus | Modules | Weekend drill |
|---|---|---|---|
| 1 | Messaging and distributed fundamentals | Messaging foundations, Kafka, AWS messaging, RabbitMQ and comparisons, Distributed fundamentals, Distributed patterns | Explain Kafka vs SQS vs RabbitMQ out loud in 2 minutes. Design "millions of events per day". |
| 2 | Scaling and data | Scaling, Caching and Redis, Rate limiting, Databases, Database scaling, Reliability | Design a rate limiter. Answer "10x traffic spike" and "slow consumers" aloud. |
| 3 | Kubernetes and platform | Kubernetes architecture, Workloads, Operations, Ecosystem, Karpenter, Helm and Kustomize | Trace `kubectl apply` to a running pod from memory. Debug five failure states aloud. |
| 4 | Infrastructure, AWS and integration | Terraform, CI/CD, AWS, Observability, Backend, System design, Senior questions, Question bank | Two full mock system designs, timed at 45 minutes. Record yourself and listen back. |

## How to practise

- **Say it out loud.** Reading an answer and saying it are different skills. Record the 30-second and 2-minute answers on your phone and listen back once.
- **Draw while you talk.** For every architecture, practise the box diagram you'd draw on a whiteboard in under 60 seconds.
- **Open scenarios before reading answers.** Each scenario's answer is hidden. Spend two minutes answering it yourself first.
- **Teach it.** If you can explain consumer group rebalancing to a non-engineer, you understand it.
- **Repeat the traps.** Interviewers reuse the same probes. The Traps sections are the cheapest marks you'll ever earn.
