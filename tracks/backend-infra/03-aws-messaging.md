# SQS, SNS, EventBridge and Kinesis

AWS gives you four messaging services that look similar and aren't. The interview question is almost always "which one, and why?". Learn each one's shape first, then the details, then how they combine.

| Service | Shape | One-line purpose |
|---|---|---|
| **SQS** | Queue (pull) | Distribute work to competing consumers, durably, with no servers |
| **SNS** | Pub/sub (push) | Fan one message out to many subscribers right now |
| **EventBridge** | Event bus with rules (push) | Route events by content between services, accounts and SaaS apps |
| **Kinesis Data Streams** | Log (pull) | Ordered, replayable streams; AWS's managed Kafka-like service |

> **Analogy** — Think of a busy restaurant.
> - **SQS** is the ticket rail in the kitchen: each order ticket is picked up by exactly one cook. If a cook drops it, it goes back on the rail.
> - **SNS** is the loudspeaker: one announcement, everyone who is listening hears it right now. If you weren't listening, you missed it.
> - **EventBridge** is a smart receptionist: it reads every note that comes in and forwards it to the right people based on what the note says.
> - **Kinesis** is the restaurant's CCTV recording: everything is kept in order for a while, and anyone can rewind and watch it again.

**How they relate.** They are not competitors so much as building blocks. A very common AWS design uses three of them together: a service publishes to **SNS** or **EventBridge** (to reach many listeners), each listener has its own **SQS** queue (to buffer and retry safely), and analytics reads the same events from **Kinesis** (to replay and aggregate). Once you see that SNS and EventBridge *distribute*, SQS *buffers work*, and Kinesis *records history*, most "which one?" questions answer themselves.

## Amazon SQS

### Understand
SQS (Simple Queue Service) is a fully managed message queue. You don't provision anything; it scales from zero to huge throughput and you pay per request. It solves "I have work to do, I want it done at least once by some worker, and I don't want to run a broker".

**Why it exists.** Without a queue, a web API that needs to do slow work (resize an image, call an LLM, send 10,000 emails) has two bad options: do it inside the request (slow responses, timeouts, lost work if the server dies) or call a worker service directly (if the worker is down or overloaded, requests fail). A queue sits in the middle as a **durable to-do list**: the API writes a note and returns immediately, and workers pick notes up at their own speed. If workers fall behind, the list just gets longer; nothing is lost. This is called **decoupling** (the API doesn't need the worker to be up) and **load levelling** (a spike becomes a longer queue, not a crash).

**Why SQS specifically.** RabbitMQ or ActiveMQ can do the same job, but you must run, patch, scale and back up the broker. SQS has no servers, no capacity planning and no upgrades. Messages are stored redundantly across several Availability Zones, so you don't think about broker failure at all.

### How it works
Follow one message through its life:

1. **Send.** Producers call `SendMessage` (or `SendMessageBatch`, up to 10 messages at once, which is cheaper). SQS stores the message on several servers across AZs and returns a message ID.
2. **Receive.** Consumers **poll**: they call `ReceiveMessage` and ask for up to 10 messages. SQS never pushes to you. Use **long polling** (`WaitTimeSeconds` up to 20): if the queue is empty, SQS holds the request open until a message arrives or 20 seconds pass, instead of returning an empty answer immediately. Short polling on an empty queue costs money for nothing and also samples only some servers, so it can miss messages that exist.
3. **Invisible while working.** A received message is not deleted. It becomes **invisible** for the **visibility timeout** (default 30 seconds, max 12 hours). Other consumers can't see it during that time. SQS also hands you a **receipt handle**, a token that proves you're the one holding it.
4. **Delete on success.** When the consumer finishes, it calls `DeleteMessage` with the receipt handle. Now the message is gone forever.
5. **Reappear on failure.** If the consumer crashes, hangs, or simply doesn't delete in time, the timeout expires and the message becomes visible again. Another consumer receives it. This is how SQS gives **at-least-once delivery without consumers holding open connections**: failure detection is just "you didn't delete it in time".
6. **Give up after N tries.** Each receive increments `ApproximateReceiveCount`. With a **redrive policy**, after `maxReceiveCount` receives, SQS moves the message to a **dead-letter queue** (DLQ) instead of offering it again. **DLQ redrive** can move messages back to the source queue after you fix the bug.

Other settings you'll be asked about:

- **Retention:** 1 minute to 14 days (default 4 days). Unprocessed messages older than this are deleted.
- **Message size:** historically 256 KB, raised to 1 MiB in 2025. Larger payloads go in S3 with a pointer in the message (the **claim-check pattern**; the SQS Extended Client Library does this for you).
- **Delay queues and message timers:** delay delivery by up to 15 minutes, for example "retry this in 5 minutes" or "send the reminder email in 10 minutes".
- **Message attributes:** typed metadata (like headers) you can read without parsing the body, such as `tenantId` or `traceparent`.

```
Producer ─► [ SQS queue ] ─► Consumer A receives msg ─► msg invisible (visibility timeout)
                    │                      ├─ success → DeleteMessage → gone
                    │                      └─ crash   → timeout expires → visible again
                    └─ received > maxReceiveCount ─► [ DLQ ] ─► alarm
```

**A worked example of the visibility timeout.** A worker takes about 40 seconds to resize a video thumbnail, but the queue's visibility timeout is the default 30 seconds. At second 30 the message reappears, worker B picks it up, and now two workers resize the same image. Both call `DeleteMessage`; the first succeeds, the second gets an error because its receipt handle is stale. You've done the work twice and maybe written two output files. The fix is to set the timeout comfortably above your slowest normal processing time (the p99), and for jobs whose length varies a lot, to **extend** it while working by calling `ChangeMessageVisibility` every so often, like a heartbeat.

### Standard vs FIFO

| | Standard | FIFO |
|---|---|---|
| Throughput | Nearly unlimited | Limited per message group; 300 API calls/s per action (3,000 messages/s with batching), much higher with high-throughput mode |
| Ordering | Best effort | Strict within a **message group ID** |
| Duplicates | Possible (at-least-once) | Deduplicated on send within a 5-minute window (dedup ID or content hash) |
| Use when | Throughput matters, consumers idempotent | Order per entity matters (per account, per order) |

**Why standard queues can reorder and duplicate.** A standard queue is spread over many servers so it can scale without limit. When you receive, SQS samples some of those servers, so an older message on one server can come back after a newer one on another. And because copies live on several servers, very rarely a copy that should have been deleted gets delivered again. SQS chose massive scale over strict guarantees. FIFO queues make the opposite choice.

**How FIFO parallelism works: message groups.** "First in, first out" for the *whole* queue would mean one message at a time, which is far too slow. So FIFO orders messages **within a message group ID** you set on each message (for example the `orderId` or `accountId`). Different groups are processed in parallel; one group strictly in order. While a message in a group is in flight, later messages in that group wait, so a slow or failing message blocks only its own group.

```
FIFO queue, MessageGroupId = accountId

group "acc-1":  m1 → m2 → m3     consumer X works on m1; m2, m3 wait
group "acc-2":  m4 → m5          consumer Y works on m4 at the same time
group "acc-3":  m6               consumer Z works on m6 at the same time
```

**FIFO deduplication.** If you send the same `MessageDeduplicationId` twice within 5 minutes (for example because your producer retried after a timeout), SQS accepts the second send but doesn't deliver it. With content-based deduplication on, SQS uses a SHA-256 hash of the body as the ID. This protects against duplicate **sends**, not duplicate **processing**: if your consumer is too slow and the message becomes visible again, it is processed twice.

> **Rule of thumb** — Default to standard SQS with idempotent consumers. Reach for FIFO only when "the order of events for one entity" is a real business requirement, and pick the group ID so that there are many groups (one per customer, not one for everything).

### In production
An image-processing service receives uploads. The API puts a message on SQS; an Auto Scaling group (or Kubernetes deployment scaled by KEDA) of workers polls, resizes the image, and deletes the message. Visibility timeout is set to 6× the typical processing time; long jobs call `ChangeMessageVisibility` as a heartbeat. After 5 failed attempts, messages go to a DLQ with a CloudWatch alarm on `ApproximateNumberOfMessagesVisible`.

**What to monitor on every SQS queue:**

| Metric | What it tells you | Alarm when |
|---|---|---|
| `ApproximateNumberOfMessagesVisible` | Backlog waiting to be processed | It keeps growing: consumers can't keep up |
| `ApproximateAgeOfOldestMessage` | How stale the oldest work is | It passes your latency SLO; usually the best single alarm |
| `ApproximateNumberOfMessagesNotVisible` | Messages in flight | Near the in-flight limit, or flat-high: workers stuck |
| DLQ `ApproximateNumberOfMessagesVisible` | Messages that failed every retry | Greater than 0 |

**Scaling consumers.** The natural scaling signal is backlog per worker: if each worker handles 10 messages/s and you want to clear any backlog within a minute, you need `backlog / (10 × 60)` workers. KEDA's SQS scaler and target-tracking policies on an Auto Scaling group both implement this idea.

> **From your work** — Your carbon-ledger analyser was an SQS worker: the backend uploaded the spreadsheet, sent an `AnalyserRequestMessage`, and a worker ran the three-phase LLM pipeline. The backend also used a per-queue concurrency limiter (10 permits for LCA sensitivity jobs) and KEDA scaled on queue depth. Mention the limiter: it shows you protect downstream systems, not just scale consumers.

### Lambda with SQS
Lambda's **event source mapping** polls SQS for you and scales consumers automatically: you write a function that receives a batch, and AWS runs the polling loop, deletes successful batches and scales up pollers as the backlog grows. Two must-knows:
- **Partial batch failures:** return `batchItemFailures` (enable `ReportBatchItemFailures`), otherwise one bad message makes the whole batch retry, including the nine messages that already succeeded.
- **Concurrency control:** set maximum concurrency on the event source mapping so Lambda doesn't flood your database. Without it, a sudden backlog can scale to hundreds of concurrent functions, each opening database connections.

Also set the queue's visibility timeout to at least **6× the function timeout**, as AWS recommends, so a batch isn't redelivered while Lambda is still retrying it.

### Say it
> **30 seconds** — SQS is AWS's managed queue: producers send, consumers poll, and a message becomes invisible while a consumer works on it. If the consumer deletes it, it's done; if it crashes, the message reappears after the visibility timeout, so you get at-least-once delivery with zero infrastructure. Standard queues scale almost without limit but can duplicate and reorder; FIFO queues give ordering per message group and send-side deduplication at lower throughput. After a few failed receives, messages go to a dead-letter queue.

> **2 minutes** — I use SQS when I need to hand work to a pool of workers without running a broker. The producer sends a message and returns straight away, which decouples the API from the worker and turns traffic spikes into a longer queue instead of errors. Consumers long-poll, and a received message is hidden for the visibility timeout rather than deleted; the worker deletes it when it succeeds, and if it crashes the message simply reappears. That's at-least-once, so I make processing idempotent. I set the visibility timeout above p99 processing time and extend it for long jobs, add a DLQ after around five receives with an alarm on it, and scale workers on backlog or oldest-message age. Standard queues are the default; I only use FIFO when per-entity order matters, with a message group per entity so different entities still run in parallel. The main things SQS can't do are replay and multiple independent consumers of the same message: for those I add SNS fan-out or use a log like Kinesis or Kafka.

### Deep dive and follow-ups
- **Visibility timeout too short:** the message reappears while still being processed, so two workers process it. Too long: a crashed worker delays the retry. Set it from p99 processing time, and extend it for long jobs.
- **SQS has no replay.** Once deleted, it's gone. If you need replay, publish to SNS/EventBridge archive or Kinesis/Kafka as well.
- **No consumer groups:** two services can't each read every message from one queue. If they both poll it, they *compete*: each gets roughly half. That's what SNS → multiple SQS queues is for.
- **In-flight limits:** a queue caps how many messages can be in flight at once (around 120,000 for standard queues; FIFO queues have their own limit), which matters if consumers receive and sit on messages.
- **Fair queues** (2025) reduce noisy-neighbour effects in standard queues when you tag messages with a tenant's group ID: if one tenant floods the queue, other tenants' messages are still delivered promptly.
- **Cost:** you pay per request (each 64 KB chunk counts as a request). Batching and long polling cut cost dramatically. A receive that returns 10 messages costs the same as one that returns 1.
- **Encryption:** SSE-SQS or SSE-KMS; access via IAM and queue policies.
- **Poison messages:** a message that always fails (bad data, a bug) will be retried until it hits the DLQ. Without a DLQ it loops until retention expires, wasting workers and hiding real failures.

### Interview questions

<details class="q"><summary>Why does SQS use a visibility timeout instead of a lock or an acknowledgement over a connection?</summary>

Because SQS is a stateless HTTP API: consumers don't hold a connection open the way they do with RabbitMQ. So SQS needs a way to detect a dead consumer without one. The visibility timeout is that detector: "if you haven't deleted it by time T, I assume you died and give it to someone else". It's simple and scales to any number of consumers. The cost is that you must pick a sensible timeout: too short gives duplicates, too long delays retries after a crash.

**Follow-up: what if processing time is unpredictable, from 5 seconds to 20 minutes?** Start with a moderate timeout and have the worker call `ChangeMessageVisibility` periodically (say every minute, extending by a few minutes) while it's still working. If the worker dies, the heartbeats stop and the message reappears soon after.

</details>

<details class="q"><summary>How do you scale SQS consumers, and what limits how far you can scale?</summary>

Scale on backlog, not CPU: the queue length (or the age of the oldest message) directly measures unfinished work. KEDA or an Auto Scaling target-tracking policy adds workers as backlog per worker rises. The limits are rarely SQS itself; they're downstream: database connections, an API's rate limit, or a third-party quota. So I cap concurrency (max replicas, Lambda maximum concurrency, or a semaphore in the worker) at what the downstream can handle. With FIFO, the number of active message groups also caps useful parallelism: ten groups means at most ten messages in flight in order.

**Follow-up: the backlog is growing but adding workers doesn't help. Why?** The bottleneck is downstream (database saturated, external API throttling), or with FIFO, all the work is in a few groups. Check consumer error rates and latency of downstream calls before adding more workers, because more workers can make a saturated database worse.

</details>

## Amazon SNS

### Understand
SNS (Simple Notification Service) is push-based pub/sub. You publish once to a **topic**, and SNS pushes a copy to every **subscription**: SQS queues, Lambda functions, HTTP endpoints, email, SMS, mobile push. It solves "many services need to know this happened".

**Why it exists.** Imagine `OrderService` needs to tell billing, shipping and analytics about each new order. Without pub/sub, `OrderService` must call each one, know their addresses, handle each one being down, and change its code every time a new team wants the event. With SNS, `OrderService` publishes once to a topic and doesn't know or care who's listening. New consumers subscribe themselves. The publisher is decoupled from the number and identity of consumers.

### How it works
- **Push, immediately.** When you publish, SNS stores the message across AZs and pushes it to all subscriptions in parallel within milliseconds.
- **No retention:** SNS is a router, not a store. It retries delivery per protocol (for example, many retries over hours for HTTP endpoints); if a subscriber is down long enough, the message is dropped (or goes to a **subscription DLQ** if you configured one). It can't replay old messages to a new subscriber.
- **Filter policies** on subscriptions let each subscriber receive only matching messages (by message attribute or by payload field). This moves filtering out of consumer code: the analytics queue never even receives small orders.
- **FIFO topics** pair with FIFO queues for ordered fan-out, with lower throughput.
- **Message size:** 256 KB; use the claim-check pattern for larger payloads.

### The classic pattern: SNS → SQS fan-out
```
OrderService ─► SNS topic "order-events" ─┬─► SQS "billing-q"   ─► Billing workers
                                          ├─► SQS "shipping-q"  ─► Shipping workers
                                          └─► SQS "analytics-q" ─► Analytics (filter: amount > 100)
```
SNS gives fan-out; each SQS queue gives each consumer its own durable buffer, retries and DLQ. A slow analytics service never slows billing.

**Why put SQS behind SNS instead of subscribing Lambdas or HTTP endpoints directly?** Direct push means SNS drives the pace: if 10,000 events arrive in a second, SNS tries to deliver 10,000 per second to your endpoint, and anything that can't keep up gets retried and eventually dropped. An SQS queue in between absorbs the burst, lets each consumer read at its own speed, keeps messages for up to 14 days, and gives each consumer its own DLQ. This "topic-queue chaining" is the standard AWS pattern for reliable fan-out.

> **Rule of thumb** — SNS answers "who needs to know?"; SQS answers "how do I process it safely?". Use them together.

<details class="q"><summary>Interview: SNS vs SQS — what's the difference and when do you combine them?</summary>

SQS is a queue: messages wait until a consumer pulls them, and each message goes to one consumer. SNS is pub/sub: messages are pushed immediately to every subscriber and not stored. So SQS is for distributing work and buffering; SNS is for broadcasting an event to many independent consumers. I combine them whenever several services need the same event reliably: publish to SNS, subscribe one SQS queue per service. That gives each service its own copy, its own pace, retries and DLQ, and the publisher doesn't know who's listening.

**Follow-up: a new service subscribes to the topic. Can it get last week's events?** No: SNS doesn't retain messages. You'd need a store with replay: EventBridge archive and replay, Kinesis, Kafka, or backfilling from the source database.

</details>

## Amazon EventBridge

### Understand
EventBridge is a serverless **event bus** with **content-based routing**. Events are JSON; **rules** match them by pattern (`source`, `detail-type`, any field in `detail`) and route them to targets (Lambda, SQS, Step Functions, API destinations, other buses or accounts). It solves "decouple many producers from many consumers across teams and accounts, with routing rules instead of code".

**Why it exists when SNS already does fan-out.** SNS is great when one publisher has a handful of subscribers that mostly want everything. In a big organisation, you have dozens of teams emitting events and dozens consuming them, across many AWS accounts, plus events from AWS itself (an EC2 instance stopped, a CodePipeline failed) and from SaaS tools (Zendesk, Shopify). You want a central place where events are described by a schema and anyone can write a rule like "send me every `OrderPlaced` from the EU with `amount > 500`" without asking the publisher to add anything. That is EventBridge: an event router for the whole organisation.

### How it works and extras
An event looks like this:

```json
{
  "source": "com.shop.orders",
  "detail-type": "OrderPlaced",
  "detail": { "orderId": "o-123", "amount": 750, "region": "eu" }
}
```

And a rule's pattern matches on any of those fields:

```json
{
  "source": ["com.shop.orders"],
  "detail-type": ["OrderPlaced"],
  "detail": { "amount": [{ "numeric": [">", 500] }], "region": ["eu"] }
}
```

- **Buses:** default (AWS service events), custom (your apps), partner (SaaS like Zendesk, Shopify).
- **Rules** match on content (prefix, numeric ranges, anything-but, exists) and each can send to several targets. Each target can also **transform** the event (input transformer) before delivery.
- **Retries and DLQs:** if a target fails, EventBridge retries for up to 24 hours with backoff, then sends to a target DLQ (an SQS queue) if configured.
- **Schema registry** with discovery, and code bindings.
- **Archive and replay:** keep events and replay a time range to a bus, which SNS can't do.
- **EventBridge Pipes:** point-to-point source → filter → enrich → target without glue code (for example DynamoDB Streams → Step Functions).
- **EventBridge Scheduler:** cron and one-off schedules at scale (millions of schedules), replacing the old pattern of CloudWatch Events cron rules.
- **Trade-offs:** higher latency than SNS (tens to hundreds of milliseconds), soft limits on `PutEvents` per region, pay per event published. Delivery is at-least-once and unordered.

> **From your work** — nexus used an EventBridge schedule to run the KPI generator weekly, which wrote markdown into the knowledge-base bucket behind the Bedrock Knowledge Base. A good, honest example of scheduled event-driven work.

<details class="q"><summary>Interview: when would you choose EventBridge over SNS?</summary>

When routing is the hard part rather than raw speed. EventBridge lets consumers filter on any field of the JSON payload with rich operators, crosses account boundaries cleanly, ingests AWS service and SaaS events natively, has a schema registry, and can archive and replay events. SNS is simpler, cheaper per message at very high volume, and lower latency, with filtering that's good but less expressive. So: internal fan-out of a high-volume event to a few known queues → SNS; an organisation-wide event backbone with many producers, consumers, accounts and rules → EventBridge.

**Follow-up: what's the main risk of EventBridge for a high-volume pipeline?** `PutEvents` has per-region soft quotas and per-event cost, latency is higher, and there's no ordering. For tens of thousands of events per second that need order or replay by many consumers, a stream (Kinesis or Kafka) fits better.

</details>

## Amazon Kinesis Data Streams

### Understand
Kinesis is AWS's managed log: ordered, replayable records in **shards**, the AWS-native alternative to Kafka.

**Why it exists.** SQS deletes a message once processed, and SNS keeps nothing. Some problems need the opposite: clickstream analytics, IoT telemetry or change data capture, where several independent applications must each read *every* record, in order, at their own pace, and be able to rewind (for example to rebuild a dashboard after a bug fix). That's a log: an append-only sequence that consumers read by position. Kinesis gives you one without running Kafka.

### How it works
- A stream is split into **shards**, the unit of capacity and of ordering. Each shard handles 1 MB/s or 1,000 records/s in and 2 MB/s out. **On-demand mode** manages shards for you; **provisioned mode** lets you choose and pay per shard-hour.
- Records are routed by **partition key**: Kinesis hashes the key to pick a shard, so every record with the same key lands in the same shard, and **ordering holds within a shard**. Pick the key so that records that must stay in order share it (a device ID, a user ID).
- Each record gets a **sequence number** within its shard. Consumers keep a **checkpoint** (the last sequence number processed) so they can resume after a restart.
- Retention 24 hours by default, up to 365 days. Records aren't deleted when read; they age out.
- Consumers use the **KCL** (Kinesis Client Library), which spreads shards across worker instances and tracks checkpoints in DynamoDB, or **Lambda**, which polls shards for you. **Enhanced fan-out** gives each consumer its own 2 MB/s per shard pushed over HTTP/2, instead of all consumers sharing 2 MB/s.
- Feeds **Amazon Data Firehose** for zero-code delivery to S3, Redshift or OpenSearch.

```
Producers ─(partitionKey = deviceId)─► hash ─┬─► Shard 1: r1 r4 r7 ...  ─┬─► Analytics app (checkpoint 7)
                                             ├─► Shard 2: r2 r5 r8 ...   ├─► Alerting app  (checkpoint 5)
                                             └─► Shard 3: r3 r6 r9 ...   └─► Firehose → S3
```

**The relationship to Kafka.** A Kinesis shard is a Kafka partition, a partition key does the same job in both, a KCL application is a consumer group, and the DynamoDB checkpoint table is the `__consumer_offsets` topic. If you understand one, you understand the other; the differences are limits, ecosystem and operations.

**Kinesis vs MSK:** Kinesis is simpler and fully serverless-ish with tight AWS integration, but has lower per-shard limits, fewer ecosystem tools, and shard-based pricing. MSK gives full Kafka (Connect, Streams, the whole client ecosystem) at the cost of more operations (MSK Serverless reduces that, with its own limits).

**Common mistakes:**
- A **hot shard**: one partition key (a huge customer) sends more than a shard's 1 MB/s, causing `ProvisionedThroughputExceededException` on that shard while others are idle. Fix with a better key or by adding a suffix to spread the key.
- Lambda consumers that throw an error on one bad record: by default the whole batch retries and **blocks the shard** until the record expires. Use bisect-on-error, maximum retry attempts and an on-failure destination.

<details class="q"><summary>Interview: Kinesis or SQS for processing click events?</summary>

It depends on how many consumers and whether replay matters. If one service just needs to process each click once (say, update a counter), SQS is simpler and cheaper to operate. If several applications need every click (real-time dashboard, fraud detection, archiving to S3), need per-user order, or must be able to reprocess history after a bug, use Kinesis: each application reads the same stream independently with its own checkpoint, and records stay for the retention period.

**Follow-up: how do you size a Kinesis stream?** From the peak ingest rate: shards = max(peak MB/s ÷ 1, peak records/s ÷ 1,000), plus headroom, and check read throughput (2 MB/s per shard shared, or enhanced fan-out). Or use on-demand mode and let AWS scale, at a higher unit price.

</details>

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

> **2 minutes (which AWS messaging service?)** — I start from the shape of the problem. If a message is a unit of work that one worker should do, it's SQS: durable, serverless, scales on its own, with a DLQ for failures. If several services need to react to the same event, I fan out: SNS to one SQS queue per consumer for high-volume internal events, or EventBridge when the routing is content-based, crosses accounts or teams, or I want archive and replay. If I need an ordered history that many applications read independently and can replay, like clickstream or CDC, it's a log: Kinesis if I want AWS-native simplicity, MSK if I want the Kafka ecosystem or very high throughput. In real systems these combine: EventBridge or SNS to distribute, SQS to buffer each consumer, Kinesis or Kafka for analytics.

<details class="q"><summary>Scenario: three teams want to react to OrderPlaced. One wants only orders over $500. One is in another AWS account. Design it.</summary>

Publish `OrderPlaced` to a custom **EventBridge** bus. Team A: a rule matching all orders → their SQS queue (to buffer and retry). Team B: a rule with a numeric filter `amount > 500` → their Lambda or queue. Team C: a rule targeting the event bus in their account (cross-account), governed by a resource policy. Turn on archive so any team can replay after a bug. If throughput or latency became the constraint, I'd switch to SNS with filter policies feeding SQS.

</details>

<details class="q"><summary>Scenario: an SQS consumer sometimes processes the same message twice. Why, and what do you do?</summary>

Standard SQS is at-least-once, and the commonest cause is a visibility timeout shorter than processing time: the message reappears while the first worker is still busy. Other causes: the worker crashes after the side effect but before `DeleteMessage`, or rare duplicate delivery by SQS itself. Fix: set visibility timeout above p99 processing time (and extend it with `ChangeMessageVisibility` for long jobs), delete promptly, and make processing idempotent with a dedupe key stored atomically with the effect. FIFO's dedup only prevents duplicate sends within 5 minutes; it doesn't remove the need for idempotency.

</details>

<details class="q"><summary>Scenario: a marketing campaign will send 10x normal order volume for two hours. What happens to your SNS → SQS → worker pipeline, and what do you prepare?</summary>

SNS and SQS absorb the spike without preparation: they scale automatically and the queues simply grow. The pressure lands on the workers and whatever they call. Prepare by: confirming the autoscaler (KEDA or target tracking on backlog) can add workers fast enough and has a sensible maximum; checking the downstream database or API can take the extra load, and capping worker concurrency below its limit so the queue absorbs the rest; making sure retention is long enough that a backlog can't expire; alarming on oldest-message age so you know if you're falling behind your SLO; and checking any Lambda concurrency limits in the account. The design goal is that a spike becomes delay, not errors.

</details>

## Traps
- **"SNS stores messages."** It doesn't; put SQS behind it for durability.
- **"FIFO means exactly-once processing."** It deduplicates sends; consumers still need idempotency.
- **Lambda + SQS without partial batch responses:** one poison message retries the entire batch, repeatedly.
- **Using EventBridge for high-throughput, low-latency pipelines:** it's a router, not a stream.
- **Forgetting the DLQ needs the same retention or longer** than the source queue (the original timestamp travels with the message).
- **Two services polling one SQS queue expecting both to get every message.** They compete; each sees about half. Use SNS fan-out.
- **One FIFO message group for everything.** You've built a single-threaded queue.
