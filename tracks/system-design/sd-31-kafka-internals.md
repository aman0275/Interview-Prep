# Kafka and queues: the internals interviewers ask about
<!-- day: 19 | short: Kafka internals -->

You've drawn "Kafka" between services many times. This module answers the questions that come next, in the order they usually come: **why a log instead of a queue**, **how ordering and scaling work**, **how Kafka avoids losing messages**, **what "exactly once" really means**, and **why it's so fast**. The full building-block tour is in [Apache Kafka](#02-kafka); this is the interview-length version.

> **Story** — An online shop sends an "order placed" message to a classic queue. The email service takes it and the message is gone. A month later the team builds a fraud service that also needs every order, and an analytics job that needs **last month's** orders too. With a queue, each new reader needs its own copy set up in advance, and history is gone. With Kafka, the orders are a **log kept for days**: the fraud service just starts reading, and the analytics job reads from a month ago. That difference, a **log you can re-read** rather than a **queue that deletes on read**, is the core of Kafka.

## Queue or log?

| | Classic queue (SQS, RabbitMQ) | Log (Kafka, Kinesis) |
|---|---|---|
| After a message is read | Deleted (once acknowledged) | Stays until retention expires |
| Many different readers | Each needs its own queue (fan-out via SNS or exchanges) | Each **consumer group** reads the same log independently |
| Replay old messages | No | Yes: rewind the offset |
| Ordering | Best effort (FIFO queues: per group, at lower throughput) | **Strict within a partition** |
| Scaling consumers | Add workers freely | Up to one consumer per partition per group |
| Per-message features | Delays, per-message retries, dead-letter queues built in | You build retries and DLQs as extra topics |
| Best for | Task distribution: "do this job once" | Event streams: "this happened", many readers, replay |

> **Analogy** — A queue is a **to-do list**: when you finish a task you cross it off, and it's gone. A log is a **newspaper archive**: every reader keeps their own bookmark, and anyone can go back and read last month's issue.

> **Rule of thumb** — "One job, one worker, no history needed" → a queue. "Several systems react to the same event, or I need replay" → Kafka.

## The model in five words: topic, partition, offset, group, replica

| Piece | What it is |
|---|---|
| **Topic** | A named stream, like `orders` |
| **Partition** | A topic is split into N ordered, append-only logs; the unit of parallelism and ordering |
| **Offset** | A record's position in its partition (0, 1, 2…); consumers store "how far I've read" |
| **Consumer group** | A set of consumers sharing the work; each partition goes to exactly one member |
| **Replica** | Each partition is copied to several brokers; one is the **leader**, the rest are followers |

```flow
title: Keys, partitions and a consumer group
p: Producer [client]
h: partition = hash(key) mod N
a: Partition 0 (order-17, order-42…)
b: Partition 1
c: Partition 2
g1: Consumer A [worker]
g2: Consumer B [worker]
p -> h
h -> a
h -> b
h -> c
a -> g1
b -> g1
c -> g2
```

### Ordering comes from the key

Records with the **same key** go to the **same partition**, and a partition is read in order by one consumer. So "all events for order 42 in order" means **key by order id**. There is **no ordering across partitions**.

> **Trap** — Adding partitions to an existing topic changes `hash(key) mod N`, so new records for a key can land in a different partition from the old ones, breaking per-key order during the change. Size partitions with headroom up front.

### Scaling: partitions cap consumers

In one group, each partition has one consumer. With 6 partitions, a 7th consumer sits idle. So the partition count is your **maximum parallelism** per group. Pick it from target throughput ÷ throughput one consumer can handle, plus headroom.

## How Kafka stores data

- Each partition is a folder of **segment files** (for example 1 GB each). Writes only append to the newest segment.
- Each segment has a sparse **offset index** and a **time index**, so "start at offset 5,000,000" or "start at yesterday 9 am" is a quick lookup, not a scan.
- **Retention** deletes whole old segments by time or size, which is cheap.
- **Log compaction** (per topic) keeps only the **latest value per key**, which turns a topic into a changelog of current state (for example user profiles).

## Replication: how Kafka doesn't lose data

| Concept | Meaning |
|---|---|
| Leader | The replica that takes all reads and writes for a partition |
| Followers | Fetch from the leader to stay copies |
| **ISR** (in-sync replicas) | Replicas that have caught up recently; only these can become leader |
| **High watermark** | The highest offset copied to every ISR member; consumers only see records up to here |
| `acks` | How many replicas must have a write before the producer is told "done" |
| `min.insync.replicas` | The fewest ISR members allowed; below this, `acks=all` writes are rejected |

**The durable setting**: replication factor 3, `min.insync.replicas=2`, producer `acks=all`. A write is confirmed only when at least two brokers have it, so one broker can die without losing confirmed data, and the cluster still accepts writes.

| `acks` | Latency | Risk |
|---|---|---|
| `0` | Lowest | Fire and forget; can lose data silently |
| `1` | Low | Leader confirmed, but if it dies before followers copy, the data is lost |
| `all` | Higher | Safe with `min.insync.replicas ≥ 2` |

> **Trap** — `acks=all` with `min.insync.replicas=1` is not safe: if the ISR shrinks to just the leader, "all" means one copy.

**Metadata**: older Kafka used ZooKeeper to track brokers and leaders. Modern Kafka uses **KRaft**, a Raft-based quorum of controller nodes inside Kafka itself, which removes ZooKeeper and handles far more partitions.

## Delivery guarantees

| Guarantee | How you get it | Risk |
|---|---|---|
| At most once | Commit the offset **before** processing | Crash after commit = lost message |
| **At least once** (the default to aim for) | Commit **after** processing | Crash before commit = processed twice |
| Exactly once (effectively) | At-least-once **plus** an idempotent consumer, or Kafka transactions for Kafka-to-Kafka | More complexity |

- The **idempotent producer** (default in modern clients) gives each producer an id and sequence numbers, so a retried send isn't written twice.
- **Transactions** let a consumer-process-produce app commit its output records and its input offsets atomically. They only cover **Kafka to Kafka**. Writing to a database or calling an API still needs your own dedup.

> **Say it** — "I design for at-least-once and make the consumer idempotent: a unique event id, and a database upsert or a processed-ids table, so a redelivery does nothing. Kafka's exactly-once covers Kafka-to-Kafka pipelines, not side effects like sending an email."

## Consumer groups and rebalancing

- A **group coordinator** broker tracks members by heartbeat and assigns partitions.
- When a member joins, leaves or is too slow, the group **rebalances** and partitions move.
- Two liveness checks: **heartbeats** (`session.timeout.ms`) and **poll interval** (`max.poll.interval.ms`: if you don't call `poll()` within it, you're considered stuck and kicked out).
- Old "eager" rebalancing stops everyone; **cooperative** rebalancing moves only the affected partitions, and **static membership** stops a restarting pod from causing a rebalance.

> **From your work** — In the Scope 3 ingestion pipeline, files arriving over SFTP or HTTP were parsed into rows, and a batching producer grouped them per key (flushing at 500 rows or on a timer), compressed them (JSON → GZIP → Base64), and merged failed batches back for retry. The consumer used manual acknowledgement, deduplicated by offset ID, isolated failures per emission category, and used a semaphore for back-pressure. Because jobs ran 1–2 hours, you set `max.poll.records=1`, concurrency 1 and `max.poll.interval.ms` to 2 hours so long jobs didn't trigger rebalances. This ran on **Azure Event Hubs' Kafka endpoint**.

How to explain that design with this module's words:
- The batching producer is your own version of Kafka's record batching.
- The consumer **acknowledged once a processing slot was held**, before the long job ran. That's deliberately **at-most-once per delivery**: a crash mid-job isn't redelivered by Kafka; the upload stays incomplete and a **reconciliation cron and retrigger endpoint** reprocess it by reference id. The reason: redelivering 1–2 hour jobs risked duplicate rows in accounting tables. Say this trade-off out loud; it shows you chose a guarantee instead of defaulting to one.
- Offset-id dedup guards against duplicates within a pod; it's in memory, so a durable processed-message table is the next step you'd name.
- The semaphore is **back-pressure**, keeping the backlog in Kafka as lag (which KEDA scales on) instead of in memory.
- The 2-hour poll interval exists because of the **poll liveness check**.

> **From your work** — Your KEDA setup scaled on Kafka lag plus SQS depth: at a combined backlog of 3 or more, go to 7 pods, otherwise 1, with a 60-second scale-up and 300-second scale-down stabilisation. Explain *why* the scale-down is slower: jobs ran for hours, and scaling down too eagerly would interrupt work, so you also had the graceful drain guard and a long termination grace period.

## Why Kafka is so fast

| Trick | Effect |
|---|---|
| **Sequential append-only writes** | Disks and SSDs are fastest at sequential I/O |
| **OS page cache** | Kafka barely caches itself; recent data is served from memory the OS already holds |
| **Zero-copy** (`sendfile`) | Data goes from page cache to the network socket without passing through the JVM |
| **Batching and compression** | Producers send batches (`linger.ms`, `batch.size`), compressed once (lz4, zstd) |
| **Partitions** | Spread load across brokers and disks; consumers read in parallel |
| Simple brokers | Consumers track their own offsets; brokers don't track per-message acks |

## Retries and dead letters

Kafka has no built-in per-message retry or DLQ, so the usual pattern is:
1. Try processing. On a **transient** error, retry a few times with backoff in the consumer.
2. Still failing? Publish to a `orders.retry` topic (optionally several with increasing delay), and move on so one bad message doesn't block the partition.
3. After the last retry, publish to `orders.dlq` with the error and original offset, alert, and provide a replay tool.

> **Trap** — Sending to a retry topic gives up per-key ordering for that message. If order matters (balance updates), block and retry in place, or park the whole key.

## Bad, good, great: "design order processing so no order is lost or double-charged"

> **Bad** — "Kafka guarantees exactly once." It doesn't for a database write or a card charge.

> **Good** — Key by order id for per-order ordering, `acks=all` with RF 3 and `min.insync.replicas=2`, commit offsets after processing, and make the consumer idempotent with an order-id unique constraint.

> **Great** — All of that, plus the **outbox pattern** on the producing side (write the order and the event in one database transaction; a relay publishes the event), so the database and Kafka can't disagree. Retry topics and a DLQ with an alert and a replay tool; consumer lag as the main health metric and the autoscaling signal; partitions sized from throughput with headroom; and cooperative rebalancing with static membership so deployments don't stall consumption.

> **In the wild** — LinkedIn built Kafka around 2010 because they had many data pipelines, each a separate point-to-point integration. A single, durable, replayable log that every system could publish to and read from replaced that tangle, and it was open-sourced through Apache. That origin is why Kafka is a **log** first and a messaging system second.

> **Remember this** —
> - Queue = delete on read, "do this job". Log = keep and replay, "this happened", many groups.
> - Same key → same partition → ordered. No order across partitions. Partitions cap consumers per group.
> - Durable = RF 3 + `min.insync.replicas=2` + `acks=all`. Consumers see up to the high watermark.
> - Aim for at-least-once + an idempotent consumer. Kafka EOS is Kafka-to-Kafka only.
> - Fast because of sequential writes, page cache, zero-copy, batching and partitions.
> - Retries and DLQs are topics you build; watch consumer lag.

> **30 seconds** — "Kafka is a partitioned, replicated, append-only log. Producers write to a topic; the key decides the partition, so ordering is per key. Consumers in a group split the partitions and track their own offsets, which allows replay and many independent readers. For durability I use replication factor 3, min in-sync replicas 2 and acks=all. I design for at-least-once delivery with idempotent consumers, and I watch consumer lag. It's fast because it writes sequentially, serves from the OS page cache with zero-copy, and batches and compresses."

## Practice

<details class="q"><summary>You have 12 partitions and 20 consumers in one group. What happens, and how would you get more parallelism?</summary>

8 consumers sit idle; each partition has exactly one consumer in a group. To go further, add partitions (planning for the key remapping), or parallelise inside each consumer: hand records to a worker pool keyed by record key so per-key order is kept (this is what libraries like Confluent's parallel consumer do).
</details>

<details class="q"><summary>A consumer keeps getting kicked out of its group during long jobs. Why, and what are the fixes?</summary>

It isn't calling `poll()` within `max.poll.interval.ms`, so the coordinator thinks it's stuck and rebalances. Fixes: fewer records per poll (`max.poll.records`), a longer poll interval sized to the longest job, or hand work to another thread, pause the partition, keep polling, and resume when done.
</details>

<details class="q"><summary>When would you pick SQS over Kafka?</summary>

For task distribution where each message is one job: per-message visibility timeouts and retries, built-in DLQs and delay, no partitions to size, and fully managed scaling. Kafka wins when several consumers need the same events, when you need replay or strict per-key ordering at high throughput, or for stream processing.
</details>

<details class="q"><summary>What is the high watermark and why can't consumers read past it?</summary>

It's the highest offset replicated to all in-sync replicas. If consumers read beyond it and the leader then failed, the new leader might not have those records, and consumers would have seen data that no longer exists. Limiting reads to the high watermark keeps what consumers see consistent across leader changes.
</details>

<details class="q"><summary>How would you choose the number of partitions for a new topic?</summary>

Measure or estimate throughput per partition for producers and consumers, divide the target peak throughput by the smaller of them, and add headroom for growth (because adding partitions later moves keys). Also consider the maximum consumer parallelism you'll need, and don't go wildly high: each partition costs open files, memory and recovery time.
</details>

## Traps

- Expecting ordering across partitions.
- `acks=1` or `min.insync.replicas=1` for important data.
- Claiming Kafka gives exactly-once for database writes or emails.
- More consumers than partitions.
- Committing offsets before processing.
- Adding partitions to a keyed topic without thinking about order.
- No DLQ, so one bad message blocks a partition forever.

## Learn more

- [Apache Kafka](#02-kafka) (the full building-block tour), [Brokers compared](#04-brokers-compared), [Design a distributed message queue](#sd-25-message-queue-scheduler).
- Alex Xu's *System Design Interview Vol. 2*, chapter "Distributed Message Queue".
- Arpit Bhayani's videos on Kafka and message brokers on his YouTube channel (search "Arpit Bhayani Kafka").
