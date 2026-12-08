# SQS, SNS, EventBridge and Kinesis

AWS gives you four messaging services that look similar and aren't. The interview question is almost always "which one, and why?". Learn each one's shape first.

| Service | Shape | One-line purpose |
|---|---|---|
| **SQS** | Queue (pull) | Distribute work to competing consumers, durably, with no servers |
| **SNS** | Pub/sub (push) | Fan one message out to many subscribers right now |
| **EventBridge** | Event bus with rules (push) | Route events by content between services, accounts and SaaS apps |
| **Kinesis Data Streams** | Log (pull) | Ordered, replayable streams; AWS's managed Kafka-like service |

## Amazon SQS

### Understand
SQS is a fully managed message queue. You don't provision anything; it scales from zero to huge throughput and you pay per request. It solves "I have work to do, I want it done at least once by some worker, and I don't want to run a broker".

### How it works
- **Producers** call `SendMessage` (or `SendMessageBatch`, up to 10 messages).
- **Consumers poll** with `ReceiveMessage`. Use **long polling** (`WaitTimeSeconds` up to 20) to avoid paying for empty responses.
- A received message becomes **invisible** for the **visibility timeout** (default 30 seconds, max 12 hours). If the consumer calls `DeleteMessage` in time, it's gone. If not, it reappears for another consumer. That's how SQS gives at-least-once delivery without consumers holding connections.
- **Redrive policy:** after `maxReceiveCount` receives, the message moves to a **dead-letter queue**. DLQ redrive can move messages back after a fix.
- **Retention:** 1 minute to 14 days (default 4 days).
- **Message size:** historically 256 KB, raised to 1 MiB in 2025. Larger payloads go in S3 with a pointer in the message (the claim-check pattern; the SQS Extended Client Library does this for you).
- **Delay queues and message timers:** delay delivery by up to 15 minutes.

```
Producer ─► [ SQS queue ] ─► Consumer A receives msg ─► msg invisible (visibility timeout)
                    │                      ├─ success → DeleteMessage → gone
                    │                      └─ crash   → timeout expires → visible again
                    └─ received > maxReceiveCount ─► [ DLQ ] ─► alarm
```

### Standard vs FIFO

| | Standard | FIFO |
|---|---|---|
| Throughput | Nearly unlimited | Limited per message group; 300 API calls/s per action (3,000 messages/s with batching), much higher with high-throughput mode |
| Ordering | Best effort | Strict within a **message group ID** |
| Duplicates | Possible (at-least-once) | Deduplicated on send within a 5-minute window (dedup ID or content hash) |
| Use when | Throughput matters, consumers idempotent | Order per entity matters (per account, per order) |

FIFO parallelism comes from **message groups**: different groups are processed in parallel, one group in order. While a message in a group is in flight, later messages in that group wait.

### In production
An image-processing service receives uploads. The API puts a message on SQS; an Auto Scaling group (or Kubernetes deployment scaled by KEDA) of workers polls, resizes the image, and deletes the message. Visibility timeout is set to 6× the typical processing time; long jobs call `ChangeMessageVisibility` as a heartbeat. After 5 failed attempts, messages go to a DLQ with a CloudWatch alarm on `ApproximateNumberOfMessagesVisible`.

> **From your work** — Your carbon-ledger analyser was an SQS worker: the backend uploaded the spreadsheet, sent an `AnalyserRequestMessage`, and a worker ran the three-phase LLM pipeline. The backend also used a per-queue concurrency limiter (10 permits for LCA sensitivity jobs) and KEDA scaled on queue depth. Mention the limiter: it shows you protect downstream systems, not just scale consumers.

### Lambda with SQS
Lambda's event source mapping polls SQS for you and scales consumers automatically. Two must-knows:
- **Partial batch failures:** return `batchItemFailures` (enable `ReportBatchItemFailures`), otherwise one bad message makes the whole batch retry.
- **Concurrency control:** set maximum concurrency on the event source mapping so Lambda doesn't flood your database.

### Say it
> **30 seconds** — SQS is AWS's managed queue: producers send, consumers poll, and a message becomes invisible while a consumer works on it. If the consumer deletes it, it's done; if it crashes, the message reappears after the visibility timeout, so you get at-least-once delivery with zero infrastructure. Standard queues scale almost without limit but can duplicate and reorder; FIFO queues give ordering per message group and send-side deduplication at lower throughput. After a few failed receives, messages go to a dead-letter queue.

### Deep dive and follow-ups
- **Visibility timeout too short:** the message reappears while still being processed, so two workers process it. Too long: a crashed worker delays the retry. Set it from p99 processing time, and extend it for long jobs.
- **SQS has no replay.** Once deleted, it's gone. If you need replay, publish to SNS/EventBridge archive or Kinesis/Kafka as well.
- **No consumer groups:** two services can't each read every message from one queue. That's what SNS → multiple SQS queues is for.
- **In-flight limits:** a queue caps how many messages can be in flight at once (around 120,000 for standard), which matters if consumers receive and sit on messages.
- **Fair queues** (2025) reduce noisy-neighbour effects in standard queues when you tag messages with a tenant's group ID.
- **Cost:** you pay per request (each 64 KB chunk counts as a request). Batching and long polling cut cost dramatically.
- **Encryption:** SSE-SQS or SSE-KMS; access via IAM and queue policies.

## Amazon SNS

### Understand
SNS is push-based pub/sub. You publish once to a **topic**, and SNS pushes a copy to every **subscription**: SQS queues, Lambda functions, HTTP endpoints, email, SMS, mobile push. It solves "many services need to know this happened".

### How it works
- No retention: SNS delivers immediately and retries per protocol; if a subscriber is down long enough, the message is dropped (or goes to a subscription DLQ).
- **Filter policies** on subscriptions let each subscriber receive only matching messages (by attribute or payload).
- **FIFO topics** pair with FIFO queues for ordered fan-out.

### The classic pattern: SNS → SQS fan-out
```
OrderService ─► SNS topic "order-events" ─┬─► SQS "billing-q"   ─► Billing workers
                                          ├─► SQS "shipping-q"  ─► Shipping workers
                                          └─► SQS "analytics-q" ─► Analytics (filter: amount > 100)
```
SNS gives fan-out; each SQS queue gives each consumer its own durable buffer, retries and DLQ. A slow analytics service never slows billing.

## Amazon EventBridge

### Understand
EventBridge is a serverless **event bus** with **content-based routing**. Events are JSON; **rules** match them by pattern (`source`, `detail-type`, any field in `detail`) and route them to targets (Lambda, SQS, Step Functions, API destinations, other buses or accounts). It solves "decouple many producers from many consumers across teams and accounts, with routing rules instead of code".

### How it works and extras
- **Buses:** default (AWS service events), custom (your apps), partner (SaaS like Zendesk, Shopify).
- **Rules** match on content (prefix, numeric ranges, anything-but, exists) and each can send to several targets.
- **Schema registry** with discovery, and code bindings.
- **Archive and replay:** keep events and replay a time range to a bus, which SNS can't do.
- **EventBridge Pipes:** point-to-point source → filter → enrich → target without glue code (for example DynamoDB Streams → Step Functions).
- **EventBridge Scheduler:** cron and one-off schedules at scale.
- **Trade-offs:** higher latency than SNS (tens to hundreds of milliseconds), soft limits on `PutEvents` per region, pay per event published. Delivery is at-least-once and unordered.

> **From your work** — nexus used an EventBridge schedule to run the KPI generator weekly, which wrote markdown into the knowledge-base bucket behind the Bedrock Knowledge Base. A good, honest example of scheduled event-driven work.

## Amazon Kinesis Data Streams

### Understand
Kinesis is AWS's managed log: ordered, replayable records in **shards**, the AWS-native alternative to Kafka.

### How it works
- Each **shard** handles 1 MB/s or 1,000 records/s in and 2 MB/s out. **On-demand mode** manages shards for you.
- Records are routed by **partition key**; ordering holds within a shard.
- Retention 24 hours by default, up to 365 days.
- Consumers use the KCL (which tracks checkpoints in DynamoDB) or Lambda. **Enhanced fan-out** gives each consumer its own 2 MB/s per shard.
- Feeds **Amazon Data Firehose** for zero-code delivery to S3, Redshift or OpenSearch.

**Kinesis vs MSK:** Kinesis is simpler and fully serverless-ish with tight AWS integration, but has lower per-shard limits, fewer ecosystem tools, and shard-based pricing. MSK gives full Kafka (Connect, Streams, the whole client ecosystem) at the cost of more operations.

## Compare: SQS vs SNS vs EventBridge vs Kinesis

| | SQS | SNS | EventBridge | Kinesis |
|---|---|---|---|---|
| Model | Queue, pull | Pub/sub, push | Bus + rules, push | Log, pull |
| Consumers per message | One | All subscribers | All matching rules' targets | Every consumer app |
| Retention | Up to 14 days | None | Optional archive | 24 h to 365 days |
| Replay | No | No | Yes (archive) | Yes |
| Ordering | FIFO per group | FIFO topics | No | Per shard |
| Routing | None | Filter policies | Rich content rules | By key to shard |
| Latency | Low (polling) | Very low | Higher | Low |
| Throughput | Huge (standard) | Huge | Quota-bound, soft limits | Per-shard limits |
| Best for | Work queues, buffering | Fast fan-out | Cross-team, cross-account integration; SaaS events | Streaming, analytics, replay |

### How to decide (say this out loud)
1. **Does each message represent work for one worker?** → SQS.
2. **Must several services react to the same event?** → SNS → SQS per subscriber for speed and simplicity; EventBridge when routing rules are complex, producers and consumers belong to different teams or accounts, or you want archive and replay or SaaS sources.
3. **Do you need ordered, replayable streams for several consumers, or stream processing?** → Kinesis (AWS-native, simpler) or MSK (Kafka ecosystem, higher scale, portability).

<details class="q"><summary>Scenario: three teams want to react to OrderPlaced. One wants only orders over $500. One is in another AWS account. Design it.</summary>

Publish `OrderPlaced` to a custom **EventBridge** bus. Team A: a rule matching all orders → their SQS queue (to buffer and retry). Team B: a rule with a numeric filter `amount > 500` → their Lambda or queue. Team C: a rule targeting the event bus in their account (cross-account), governed by a resource policy. Turn on archive so any team can replay after a bug. If throughput or latency became the constraint, I'd switch to SNS with filter policies feeding SQS.

</details>

<details class="q"><summary>Scenario: an SQS consumer sometimes processes the same message twice. Why, and what do you do?</summary>

Standard SQS is at-least-once, and the commonest cause is a visibility timeout shorter than processing time: the message reappears while the first worker is still busy. Other causes: the worker crashes after the side effect but before `DeleteMessage`, or rare duplicate delivery by SQS itself. Fix: set visibility timeout above p99 processing time (and extend it with `ChangeMessageVisibility` for long jobs), delete promptly, and make processing idempotent with a dedupe key stored atomically with the effect. FIFO's dedup only prevents duplicate sends within 5 minutes; it doesn't remove the need for idempotency.

</details>

## Traps
- **"SNS stores messages."** It doesn't; put SQS behind it for durability.
- **"FIFO means exactly-once processing."** It deduplicates sends; consumers still need idempotency.
- **Lambda + SQS without partial batch responses:** one poison message retries the entire batch, repeatedly.
- **Using EventBridge for high-throughput, low-latency pipelines:** it's a router, not a stream.
- **Forgetting the DLQ needs the same retention or longer** than the source queue (the original timestamp travels with the message).
