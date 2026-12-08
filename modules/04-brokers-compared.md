# RabbitMQ, Redis Streams and the big comparison

## RabbitMQ

### Understand
RabbitMQ is a traditional **message broker**: smart broker, simple consumers. It shines when messages need **flexible routing**, per-message acknowledgement, priorities, TTLs and request/reply, at moderate throughput with low latency.

### How it works
RabbitMQ implements AMQP 0-9-1. Producers never write to queues directly; they publish to an **exchange**, which routes copies to **queues** through **bindings**.

```
Producer ─► Exchange ──binding(routing key / pattern)──► Queue ─► Consumer (push, prefetch N)

Exchange types:
  direct   routing key == binding key           e.g. "payment.failed" → failures queue
  topic    pattern match with * and #           e.g. "order.*.eu" → EU queue
  fanout   copy to every bound queue            broadcast
  headers  match on message headers
```

- **Push with prefetch:** the broker pushes messages to consumers; `basic.qos(prefetch)` caps unacked messages per consumer (back-pressure).
- **Acks:** consumers `ack`, `nack` or `reject`; unacked messages are redelivered if the channel closes.
- **Dead-letter exchanges (DLX):** rejected or expired messages are rerouted, which is how you build retries with delay.
- **Queue types:** classic queues; **quorum queues** (replicated with Raft, the right default for durability); **streams** (an append-only log with replay, added in 3.9, Kafka-like).
- Messages are deleted once acknowledged (except in streams).

### In production
A notification platform publishes `notify.email.high`, `notify.sms.low` and so on to a topic exchange. Separate queues per channel and priority let them scale email workers independently and give password-reset emails a priority queue. Failed deliveries go through a DLX with a TTL to retry after 30 seconds.

### Say it
> **30 seconds** — RabbitMQ is a broker where producers publish to exchanges, and exchanges route messages to queues by rules: direct keys, topic patterns, fanout or headers. Consumers get messages pushed with a prefetch limit and ack each one, and acknowledged messages are deleted. I pick it when routing is complex or I need per-message features like priorities, TTLs, delayed retries or RPC-style request/reply, and throughput is in the tens of thousands per second rather than millions.

### Traps
- Large backlogs hurt RabbitMQ: it's designed for queues that stay short. Kafka is designed for huge retained logs.
- Ordering breaks with multiple competing consumers or requeues.
- Classic mirrored queues are deprecated; use quorum queues.

## Redis Streams (and Redis pub/sub)

### Understand
Redis Streams is an append-only log data type inside Redis, with consumer groups. It gives you Kafka-like semantics for lightweight cases, in a system you probably already run.

### How it works
- `XADD orders * field value` appends an entry with an auto ID (`timestamp-sequence`).
- `XGROUP CREATE` makes a consumer group; `XREADGROUP` delivers new entries to consumers in that group.
- Delivered but unacknowledged entries sit in the **Pending Entries List (PEL)** until `XACK`. `XAUTOCLAIM` lets another consumer take over entries idle too long (a crashed consumer's work).
- `MAXLEN ~ 1000000` trims the stream, because everything lives in memory.

**Redis pub/sub** is different: fire and forget, no persistence. If a subscriber is disconnected, it misses the message. Good for cache-invalidation broadcasts, never for work.

> **From your work** — You used Redis pub/sub to tell every pod to reload its startup maps. That's the right tool: a missed message just means a pod reloads later (or at its next restart), so durability isn't needed. If an interviewer asks "what if a pod misses it?", say: reloads also happen on startup, and you could add a version number that each pod checks periodically.

### Trade-offs
Memory-bound and limited by single-node replication (asynchronous, so a failover can lose acknowledged writes). Great for modest volumes, short retention and low latency; not a replacement for Kafka at scale.

## The big comparison: Kafka vs SQS vs RabbitMQ (plus Kinesis and Redis Streams)

### What each one fundamentally is

| | Kafka | SQS | RabbitMQ | Kinesis | Redis Streams |
|---|---|---|---|---|---|
| Model | Distributed log | Managed queue | Broker with routing | Managed log | In-memory log |
| Consumption | Pull, offset per group | Pull, visibility timeout | Push with prefetch | Pull, checkpoint | Pull, consumer groups |
| After consumption | Kept until retention | Deleted | Deleted (except streams) | Kept until retention | Kept until trimmed |
| Replay | Yes | No | Streams only | Yes | Yes |
| Ordering | Per partition | FIFO per group | Per queue, single consumer | Per shard | Per stream |
| Fan-out | Many consumer groups, free | Needs SNS + queues | Exchanges | Many consumers | Many groups |
| Throughput | Millions/s | Effectively unlimited (standard) | Tens of thousands/s per node | 1 MB/s per shard | Hundreds of thousands/s, memory-bound |
| Latency | Low ms | Tens of ms | Sub-ms to low ms | ~70 ms–1 s typical (enhanced fan-out lower) | Sub-ms |
| Operations | Heavy (or MSK/Confluent) | None | Medium | Low | Low if you have Redis |
| Routing | By key to partition | None | Rich | By key to shard | None |
| Per-message features | None (offset-based) | Delay, DLQ, visibility | Priority, TTL, DLX, RPC | None | PEL, claim |

### Architectural differences that drive the choice
- **Who tracks state:** Kafka consumers track one offset per partition, so the broker is cheap and fast and replay is free. SQS and RabbitMQ track every message's state, which enables per-message acks, retries and priorities but makes huge backlogs and replay expensive or impossible.
- **Parallelism:** Kafka's parallelism is fixed by partitions; SQS's by however many consumers you run; RabbitMQ's by consumers per queue.
- **Failure handling:** in Kafka, a failing message blocks its partition unless you build retry topics. In SQS and RabbitMQ, a failing message is retried on its own while others continue.

### Cost thinking
- **SQS:** pay per request; nearly free at low volume, expensive at very high, sustained volume (billions of requests a month), where a Kafka cluster can be cheaper.
- **Kafka / MSK:** pay for brokers and storage around the clock, even when idle. Cheap per message at high volume; expensive for small workloads. MSK Serverless sits in between.
- **RabbitMQ:** pay for nodes (Amazon MQ, CloudAMQP, or self-hosted).
- **Hidden cost:** people. Self-managed Kafka needs expertise; SQS needs almost none.

### Decision guide

| Requirement | Choose | Because |
|---|---|---|
| Background jobs, task queue, serverless | SQS | Zero operations, per-message retries, DLQ built in |
| Event streaming to many consumers, replay, analytics, CDC | Kafka (MSK/Confluent) | Retained log, consumer groups, ecosystem |
| Complex routing, priorities, RPC, per-message TTL | RabbitMQ | Exchanges and per-message features |
| Ordered stream on AWS with minimal operations | Kinesis | Managed, integrates with Lambda and Firehose |
| Lightweight stream with Redis already in place | Redis Streams | No new infrastructure |
| Fan-out across teams and accounts with filtering | EventBridge (or SNS → SQS) | Content routing, archive and replay |

### Say it
> **2 minutes** — The first question I ask is whether we need a queue or a log. If each message is a job for one worker and then it's done, a queue fits: SQS if we're on AWS and want zero operations, RabbitMQ if we need routing, priorities or request/reply. If several independent consumers need the same events, or we need to replay history, or we're doing stream processing or CDC, that's a log, so Kafka, or Kinesis if we want something AWS-native and simpler. Then I check ordering: Kafka orders per partition, SQS FIFO per message group, and RabbitMQ only per queue with one consumer. Then throughput and cost: Kafka is cheapest per message at sustained high volume but costs money and expertise when idle; SQS is pay per request and nearly free at low volume. A pattern I like on AWS is Kafka or Kinesis as the event backbone, with SQS queues in front of individual worker services, so each gets per-message retries and DLQs.

<details class="q"><summary>Scenario: you're building a payment-notification system. 5,000 events per second, each event must be processed by billing, fraud and email. Which broker?</summary>

Three independent consumers of the same events means fan-out with independent progress, so either Kafka (one topic, three consumer groups) or SNS → three SQS queues. At 5,000/s both work. I'd pick by context: if we already run MSK and want replay for fraud-model reprocessing and audit, Kafka keyed by `accountId` for per-account order. If we're a serverless AWS shop with no Kafka, SNS → SQS (FIFO with `accountId` as the message group if order matters), because it needs no operations. Either way: idempotent consumers keyed on the payment event ID, a DLQ per consumer, and alarms on lag or queue age.

</details>

<details class="q"><summary>Scenario: an interviewer asks "why not just use Kafka for everything?"</summary>

Because Kafka's strengths cost something. Work queues with uneven job durations fit Kafka badly: a slow message blocks its partition, parallelism is capped by partitions, and there are no per-message retries, delays or priorities without building them. For a small team, running Kafka is a real operational burden even when managed. For simple background jobs SQS is cheaper, simpler and scales on its own. I use Kafka when I need its specific properties: retained, replayable, ordered streams consumed by many independent services.

</details>

## Traps
- Treating Kafka as a job queue and then being surprised by head-of-line blocking.
- Choosing RabbitMQ for event sourcing or long retention: it isn't a log (except streams).
- Saying "SQS is unordered" without mentioning FIFO, or "Kafka is ordered" without "per partition".
