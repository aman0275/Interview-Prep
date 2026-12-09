# RabbitMQ, Redis Streams and the big comparison

By now you've met Kafka (a log), SQS (a managed queue), SNS and EventBridge (routers) and Kinesis (a managed log). This module adds the two other brokers interviewers like to compare against Kafka, RabbitMQ and Redis Streams, and then puts everything side by side so you can choose and defend a choice.

## RabbitMQ

### Understand
RabbitMQ is a traditional **message broker**: smart broker, simple consumers. It shines when messages need **flexible routing**, per-message acknowledgement, priorities, TTLs and request/reply, at moderate throughput with low latency.

**Why it exists.** In Kafka, the broker is deliberately "dumb": it stores an ordered log and consumers decide where to read. That makes Kafka fast, but it means the broker can't do anything clever with an individual message. Many business systems need exactly that cleverness: "send EU orders to this team, high-priority emails ahead of newsletters, retry this one message in 30 seconds, drop it if it's older than 5 minutes, and send the reply back to whoever asked". RabbitMQ puts that logic in the broker, so producers and consumers stay simple.

> **Analogy** — RabbitMQ is a post office. You (the producer) never walk into someone's house to drop a letter in their mailbox. You hand the letter to the sorting office (the **exchange**) with an address on it (the **routing key**). The sorting office has rules (the **bindings**) that decide which mailboxes (the **queues**) get a copy. Each resident (the **consumer**) empties their own mailbox and signs for each letter (the **ack**).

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

**The four exchange types in plain words:**
- **Direct:** exact match. A message with routing key `payment.failed` goes to every queue bound with exactly `payment.failed`. Use it for simple "type of job → queue" routing.
- **Topic:** pattern match on dot-separated words. `*` matches exactly one word, `#` matches zero or more. A queue bound with `order.*.eu` gets `order.created.eu` and `order.cancelled.eu` but not `order.created.us`. A queue bound with `order.#` gets every order event. This is the most useful exchange in practice.
- **Fanout:** ignores the routing key and copies the message to every bound queue. Pub/sub broadcast, like SNS.
- **Headers:** routes on message header values instead of the routing key. Rarely used.

**How a message is consumed:**
- **Push with prefetch:** the broker pushes messages to consumers over a long-lived connection (unlike SQS, where consumers poll). `basic.qos(prefetch)` caps how many unacknowledged messages a consumer may hold at once. This is **back-pressure**: with prefetch 10, a slow consumer gets at most 10 messages, and the rest wait in the queue for faster consumers. Prefetch 1 gives the fairest distribution for slow, uneven jobs; prefetch 50–300 gives the best throughput for fast, small messages.
- **Acks:** consumers `ack` (done, delete it), `nack` or `reject` (failed; requeue it or dead-letter it). If the consumer's channel or connection closes with messages unacknowledged, RabbitMQ assumes the consumer died and **redelivers** them to another consumer, flagged `redelivered=true`. That's at-least-once, the same as SQS, but failure is detected by a dropped connection rather than a timeout. (RabbitMQ also enforces a consumer acknowledgement timeout, 30 minutes by default, so a stuck consumer can't hold a message forever.)
- **Dead-letter exchanges (DLX):** rejected or expired messages are rerouted to another exchange, which is how you build retries with delay.
- **Queue types:** classic queues; **quorum queues** (replicated with Raft, the right default for durability); **streams** (an append-only log with replay, added in 3.9, Kafka-like).
- Messages are deleted once acknowledged (except in streams).

**Building delayed retries with a DLX (a classic interview question).** RabbitMQ has no built-in "retry in 30 seconds", so you combine TTL and dead-lettering:

```
work.queue ──consumer fails, rejects (no requeue)──► DLX "retry" ─► retry.30s queue (TTL 30 s, no consumers)
     ▲                                                                       │
     └─────────────── after 30 s the message expires, dead-letters back ─────┘
After N attempts (count in a header) → publish to parking.queue for humans
```

The message sits in a queue that nobody consumes; when its TTL expires, it is dead-lettered back to the work queue. Several retry queues (5 s, 30 s, 5 min) give exponential backoff. The delayed-message plugin is an alternative.

**Why quorum queues matter.** A classic queue lives on one node; if that node dies, the queue is unavailable (and non-durable messages are lost). The old fix, "mirrored classic queues", was slow and could lose data, and has been removed in RabbitMQ 4.0. **Quorum queues** replicate each queue to (typically) three nodes using the **Raft** consensus algorithm: a write is confirmed only after a majority stores it, and if the leader dies a follower takes over. Use them for anything you can't afford to lose. Pair them with **publisher confirms** so the producer knows the broker has safely stored each message.

### In production
A notification platform publishes `notify.email.high`, `notify.sms.low` and so on to a topic exchange. Separate queues per channel and priority let them scale email workers independently and give password-reset emails a priority queue. Failed deliveries go through a DLX with a TTL to retry after 30 seconds.

```
                        ┌─ binding "notify.email.high" ─► email.high.q ─► 10 email workers
Producer ─► topic "notify" ├─ binding "notify.email.low"  ─► email.low.q  ─► 2 email workers
                        └─ binding "notify.sms.*"       ─► sms.q        ─► 3 sms workers
```

**Request/reply (RPC) over RabbitMQ.** A client publishes a request with a `reply_to` queue name and a `correlation_id`. The server processes it and publishes the response to that reply queue with the same correlation ID, so the client matches responses to requests. It's useful when you need a response but want the broker's buffering and load balancing; for most synchronous calls, plain HTTP or gRPC is simpler.

### Say it
> **30 seconds** — RabbitMQ is a broker where producers publish to exchanges, and exchanges route messages to queues by rules: direct keys, topic patterns, fanout or headers. Consumers get messages pushed with a prefetch limit and ack each one, and acknowledged messages are deleted. I pick it when routing is complex or I need per-message features like priorities, TTLs, delayed retries or RPC-style request/reply, and throughput is in the tens of thousands per second rather than millions.

> **2 minutes** — RabbitMQ is a smart broker. Producers publish to an exchange with a routing key, and bindings decide which queues get a copy: exact match for direct exchanges, wildcard patterns for topic exchanges, everyone for fanout. Consumers hold a connection, the broker pushes messages up to a prefetch limit, and each message is acknowledged individually; if a consumer dies, its unacked messages are redelivered. That per-message tracking is what gives RabbitMQ priorities, per-message TTLs, dead-letter exchanges for retries, and request/reply. For durability I use quorum queues, which replicate with Raft, plus publisher confirms. The trade-off against Kafka is that RabbitMQ deletes messages once acked, so there's no replay outside streams, and it's built for queues that stay short: a backlog of millions of messages hurts it, while Kafka is built to retain huge logs. So it's my choice for complex routing of tasks at moderate scale, not for an event backbone.

### Traps
- Large backlogs hurt RabbitMQ: it's designed for queues that stay short. Kafka is designed for huge retained logs.
- Ordering breaks with multiple competing consumers or requeues.
- Classic mirrored queues are deprecated (removed in 4.0); use quorum queues.
- Leaving `autoAck` on: the message is considered delivered the moment it's sent, so a consumer crash loses it (at-most-once).
- Unlimited prefetch: one consumer grabs thousands of messages into memory and the others sit idle.

### Interview questions

<details class="q"><summary>Explain RabbitMQ's exchange, binding and queue, and why producers don't publish to queues directly.</summary>

A queue holds messages for consumers. An exchange receives messages from producers and decides where they go. A binding is a rule connecting an exchange to a queue, like "topic `order.*.eu` goes to the EU queue". Producers publish to exchanges so they don't need to know who consumes: you can add a new queue with a new binding, say an audit queue bound with `#`, and every message starts flowing there without touching the producer. That's the same decoupling as pub/sub, with routing rules held in the broker.

**Follow-up: what happens if a message matches no binding?** It's dropped silently, unless the producer sets the `mandatory` flag (then it's returned to the producer) or the exchange has an alternate exchange configured to catch unroutable messages.

</details>

<details class="q"><summary>How does RabbitMQ deliver at-least-once, and how can you lose messages anyway?</summary>

At-least-once needs three things: the producer uses **publisher confirms** (it knows the broker stored the message), queues and messages are **durable** (quorum queues, persistent messages), and consumers use **manual acks** after processing. You lose messages when any of those is missing: publishing without confirms during a broker restart, using non-durable or classic single-node queues when a node fails, or `autoAck` with a consumer that crashes mid-processing. Unroutable messages without `mandatory` are another silent loss.

</details>

## Redis Streams (and Redis pub/sub)

### Understand
Redis Streams is an append-only log data type inside Redis, with consumer groups. It gives you Kafka-like semantics for lightweight cases, in a system you probably already run.

**Why it exists.** Lots of teams already run Redis for caching. For a modest event stream (thousands of events per second, kept for hours), adding Kafka means new infrastructure, new skills and new cost. Redis Streams gives a retained log with consumer groups, acknowledgements and failover of stuck work, inside the Redis you already have.

### How it works
- `XADD orders * field value` appends an entry with an auto ID (`timestamp-sequence`, for example `1733900000000-0`). IDs always increase, so the stream is ordered by time of insertion.
- `XREAD` reads from a position, like a Kafka consumer without a group: every reader sees every entry.
- `XGROUP CREATE` makes a consumer group; `XREADGROUP` delivers new entries to consumers in that group, with each entry going to **one** consumer in the group (so consumers in a group share the work, like a Kafka consumer group, but without partitions: any consumer can get any entry).
- Delivered but unacknowledged entries sit in the **Pending Entries List (PEL)** until `XACK`. `XAUTOCLAIM` lets another consumer take over entries idle too long (a crashed consumer's work).
- `MAXLEN ~ 1000000` trims the stream, because everything lives in memory.

```
XADD ─► stream "orders":  1-0  2-0  3-0  4-0  5-0
                                         ▲
group "billing" last-delivered-id ───────┘
   consumer A: PEL {3-0}   (delivered, not yet acked)
   consumer B: PEL {4-0}
   A crashes → after 60 s idle, B runs XAUTOCLAIM and takes 3-0
```

The PEL is what makes Redis Streams safe for work: a delivered entry isn't forgotten until someone acknowledges it, and stuck entries can be reclaimed. Count deliveries (the PEL tracks a delivery counter) and move entries that fail too often to a separate "dead" stream.

**Redis pub/sub** is different: fire and forget, no persistence. If a subscriber is disconnected, it misses the message. Good for cache-invalidation broadcasts, never for work.

> **From your work** — You used Redis pub/sub to tell every pod to reload its startup maps. That's the right tool: a missed message just means a pod reloads later (or at its next restart), so durability isn't needed. If an interviewer asks "what if a pod misses it?", say: reloads also happen on startup, and you could add a version number that each pod checks periodically.

### Trade-offs
Memory-bound and limited by single-node replication (asynchronous, so a failover can lose acknowledged writes). Great for modest volumes, short retention and low latency; not a replacement for Kafka at scale.

| | Redis Streams | Kafka |
|---|---|---|
| Storage | RAM (optionally persisted) | Disk, retained for days or forever |
| Scaling | One stream lives on one shard | Partitions spread across brokers |
| Durability | Async replication; a failover can lose recent writes | Replicated with `acks=all` and ISR |
| Ordering and parallelism | One ordered stream; any group member gets any entry | Order per partition; one consumer per partition |
| Ecosystem | Small | Connect, Streams, schema registry |

<details class="q"><summary>Interview: Redis pub/sub vs Redis Streams — when would you use each?</summary>

Pub/sub is fire-and-forget broadcast: subscribers connected right now get the message, anyone disconnected misses it, and nothing is stored. It's ideal for signals where missing one is harmless, like "invalidate your local cache" or live chat presence. Streams store entries, support consumer groups, acknowledgements and reclaiming stuck work, so they suit actual work items or events you can't lose, at modest scale. If you'd be upset to lose a message, don't use pub/sub.

**Follow-up: how would you make the cache-reload broadcast reliable without changing tools?** Pair the broadcast with a version number in Redis: each pod reloads when it receives the message, and also checks the version periodically (and on startup), reloading if it's behind. A missed message then only delays the reload.

</details>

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

**Why "who tracks state" is the root of everything.** Picture a Kafka partition as a book and each consumer group as a bookmark. The broker doesn't care which pages you've read; it just keeps the book. Adding another reader costs one more bookmark, and rereading is moving the bookmark back. Now picture SQS or RabbitMQ as a pile of letters where the broker tracks every letter: "unread", "being read by Alice", "done". That bookkeeping costs work per message, which is why these systems delete messages once done (no replay) and struggle when piles get huge, but it's also what lets them retry *one* letter, delay *one* letter, or prioritise *one* letter. Kafka can't do that, because a bookmark can only point at a single position: if message 5 fails, the bookmark can't move past it without either skipping it or blocking everything behind it. Every row in the table above follows from this one difference.

```
Log (Kafka, Kinesis, Redis Streams)          Queue (SQS, RabbitMQ)
partition: [0][1][2][3][4][5][6]             msg A: in flight (worker 1)
group "billing"  ──────────▲ offset 4        msg B: visible
group "fraud"    ───▲ offset 2               msg C: in flight (worker 2)
broker state per group: one number           broker state: one record per message
```

### Cost thinking
- **SQS:** pay per request; nearly free at low volume, expensive at very high, sustained volume (billions of requests a month), where a Kafka cluster can be cheaper.
- **Kafka / MSK:** pay for brokers and storage around the clock, even when idle. Cheap per message at high volume; expensive for small workloads. MSK Serverless sits in between.
- **RabbitMQ:** pay for nodes (Amazon MQ, CloudAMQP, or self-hosted).
- **Hidden cost:** people. Self-managed Kafka needs expertise; SQS needs almost none.

**A rough worked example.** 1,000 messages per second, all day, is about 2.6 billion messages a month. With SQS, each message costs at least three requests (send, receive, delete), so even with batching of 10 you're looking at hundreds of millions of billable requests a month, which is real money. A small three-broker MSK cluster has a fixed monthly cost that doesn't grow with message count. At 10 messages per second the picture flips: SQS costs almost nothing, while the Kafka cluster costs the same as before. Always ask "what's the sustained volume?" before discussing cost.

### Decision guide

| Requirement | Choose | Because |
|---|---|---|
| Background jobs, task queue, serverless | SQS | Zero operations, per-message retries, DLQ built in |
| Event streaming to many consumers, replay, analytics, CDC | Kafka (MSK/Confluent) | Retained log, consumer groups, ecosystem |
| Complex routing, priorities, RPC, per-message TTL | RabbitMQ | Exchanges and per-message features |
| Ordered stream on AWS with minimal operations | Kinesis | Managed, integrates with Lambda and Firehose |
| Lightweight stream with Redis already in place | Redis Streams | No new infrastructure |
| Fan-out across teams and accounts with filtering | EventBridge (or SNS → SQS) | Content routing, archive and replay |

> **Rule of thumb** — Ask four questions in this order: (1) one consumer per message, or many? (2) do we need replay? (3) what must be ordered, and relative to what? (4) what's the sustained volume and who will operate it? The first two pick queue vs log; the last two pick the product.

### Say it
> **2 minutes** — The first question I ask is whether we need a queue or a log. If each message is a job for one worker and then it's done, a queue fits: SQS if we're on AWS and want zero operations, RabbitMQ if we need routing, priorities or request/reply. If several independent consumers need the same events, or we need to replay history, or we're doing stream processing or CDC, that's a log, so Kafka, or Kinesis if we want something AWS-native and simpler. Then I check ordering: Kafka orders per partition, SQS FIFO per message group, and RabbitMQ only per queue with one consumer. Then throughput and cost: Kafka is cheapest per message at sustained high volume but costs money and expertise when idle; SQS is pay per request and nearly free at low volume. A pattern I like on AWS is Kafka or Kinesis as the event backbone, with SQS queues in front of individual worker services, so each gets per-message retries and DLQs.

<details class="q"><summary>Scenario: you're building a payment-notification system. 5,000 events per second, each event must be processed by billing, fraud and email. Which broker?</summary>

Three independent consumers of the same events means fan-out with independent progress, so either Kafka (one topic, three consumer groups) or SNS → three SQS queues. At 5,000/s both work. I'd pick by context: if we already run MSK and want replay for fraud-model reprocessing and audit, Kafka keyed by `accountId` for per-account order. If we're a serverless AWS shop with no Kafka, SNS → SQS (FIFO with `accountId` as the message group if order matters), because it needs no operations. Either way: idempotent consumers keyed on the payment event ID, a DLQ per consumer, and alarms on lag or queue age.

**Follow-up: the email provider is down for an hour. What happens in each design?** With SQS, the email queue grows and messages retry until the provider recovers (retention is days); billing and fraud are unaffected because they have their own queues. With Kafka, the email consumer group's lag grows while it retries (or parks failures in a retry topic); the other groups keep going because each group has its own offset. Either way the outage is isolated to one consumer, which is the point of independent fan-out.

</details>

<details class="q"><summary>Scenario: an interviewer asks "why not just use Kafka for everything?"</summary>

Because Kafka's strengths cost something. Work queues with uneven job durations fit Kafka badly: a slow message blocks its partition, parallelism is capped by partitions, and there are no per-message retries, delays or priorities without building them. For a small team, running Kafka is a real operational burden even when managed. For simple background jobs SQS is cheaper, simpler and scales on its own. I use Kafka when I need its specific properties: retained, replayable, ordered streams consumed by many independent services.

</details>

<details class="q"><summary>Scenario: jobs take anywhere from 2 seconds to 30 minutes (report generation). Kafka, SQS or RabbitMQ?</summary>

A queue, not a log. With Kafka, one 30-minute job blocks every message behind it in that partition, and consumers that take too long between polls are kicked out of the group (`max.poll.interval.ms`), triggering rebalances. SQS handles it well: each job is independent, I set a moderate visibility timeout and extend it while working, and scale workers on backlog. RabbitMQ also works, with prefetch 1 so a worker holding a long job doesn't hoard more. I'd pick SQS on AWS for zero operations.

</details>

## Traps
- Treating Kafka as a job queue and then being surprised by head-of-line blocking.
- Choosing RabbitMQ for event sourcing or long retention: it isn't a log (except streams).
- Saying "SQS is unordered" without mentioning FIFO, or "Kafka is ordered" without "per partition".
- Comparing cost without asking about sustained volume.
