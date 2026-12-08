# Messaging foundations

Before Kafka or SQS, you need the vocabulary every messaging question is really testing: synchronous vs asynchronous, queues vs logs, delivery guarantees, ordering, retries, dead-letter queues and idempotency. Get these right and every broker becomes a variation on a theme.

## Synchronous vs asynchronous communication

### Understand
When service A calls service B over HTTP and waits, A's availability and latency now include B's. Chain five services and their availabilities multiply: five services at 99.9% give you about 99.5% end to end. Asynchronous messaging breaks that chain. A drops a message on a broker and carries on; B processes it when it can. The broker absorbs bursts and outages.

### How it works
- **Synchronous (request/response):** REST, gRPC. The caller blocks (or awaits) for the answer. Simple to reason about; errors come back immediately.
- **Asynchronous (fire and forget, or request/reply over queues):** the producer writes to a broker; one or more consumers process later. The producer only knows the broker accepted the message.

```
Sync:   Client ──► Order ──► Payment ──► Inventory      (latency adds up, failures cascade)
Async:  Client ──► Order ──► [broker] ──► Payment
                                     └──► Inventory     (Order returns once the broker has it)
```

### In production
An e-commerce checkout: the user needs to know the payment succeeded, so `Order → Payment` stays synchronous. But sending the confirmation email, updating analytics, notifying the warehouse and awarding loyalty points are side effects; they go on an event (`OrderPlaced`) that several consumers react to. The checkout stays fast and doesn't fail because the email service is down.

### Say it
> **30 seconds** — I use synchronous calls when the caller genuinely needs the answer to continue, like authorising a payment. Everything else, especially side effects and fan-out, goes asynchronous through a broker. That decouples availability, smooths traffic spikes, and lets new consumers subscribe without changing the producer. The price is eventual consistency and harder debugging, so you need idempotent consumers, DLQs and tracing across the async hop.

### Deep dive
- **Temporal coupling** (both must be up at once) is what async removes. **Data coupling** (shared schema) remains: you need schema versioning.
- **Async request/reply** exists (reply queue plus correlation ID), but if you need it everywhere, you probably wanted sync.
- **Latency vs throughput:** async improves throughput and resilience but usually increases end-to-end latency for any single item.
- **Back-pressure is visible in async systems** as queue depth or consumer lag, which is a great autoscaling signal. In sync systems it shows up as timeouts and thread exhaustion.

### Compare

| | Synchronous | Asynchronous |
|---|---|---|
| Coupling | Temporal + data | Data only |
| Failure | Cascades upstream | Absorbed by the broker |
| Latency for one item | Lower | Higher (queueing) |
| Consistency | Immediate | Eventual |
| Debugging | Stack trace, one request | Needs correlation IDs and tracing |
| Best for | Queries, commands needing an answer | Side effects, fan-out, workloads that spike, long jobs |

<details class="q"><summary>Scenario: a report endpoint takes 90 seconds and clients time out. What do you change?</summary>

Make it asynchronous. `POST /reports` validates the request, writes a job row with status `PENDING`, publishes a message and returns `202 Accepted` with a job ID. A worker consumes the message, builds the report, stores it in S3 and updates the status. The client polls `GET /reports/{id}` or receives a webhook or server-sent event when it's done. Add idempotency on the POST (an idempotency key) so retries don't create duplicate jobs, and a DLQ for jobs that keep failing.

</details>

### Traps
- Saying async is "faster". It's more **resilient** and has better **throughput**; one request usually takes longer.
- Forgetting that the producer must handle the broker being unavailable (buffer, retry, or the outbox pattern).

## Queues, pub/sub and logs: three models

### Understand
All brokers are one of three shapes, and the shape decides almost everything:

| Model | What happens to a message | Examples |
|---|---|---|
| **Queue (point to point)** | One consumer gets it; once acknowledged, it's deleted | SQS, RabbitMQ queue |
| **Pub/sub (fan-out)** | Every subscriber gets a copy pushed to it | SNS, RabbitMQ fanout exchange, EventBridge, Redis pub/sub |
| **Log (stream)** | Appended and kept for a retention period; each consumer group tracks its own position and can rewind | Kafka, Kinesis, Redis Streams, Pulsar |

### How it works
- In a **queue**, the broker tracks per-message state (in flight, acked). Consumers compete; adding consumers adds throughput with no upper limit set by structure.
- In a **log**, the broker tracks almost nothing per message. Each consumer group stores one number per partition: its offset. That's why logs are so cheap and fast, and why replay is free.

> **Rule of thumb** — Queue = "do this work once". Pub/sub = "tell everyone this happened". Log = "here's the history; read it as many times as you like".

## Delivery guarantees

### Understand
Networks and processes fail between "message sent", "message processed" and "acknowledgement recorded". Where you place the acknowledgement decides what you get:

- **At-most-once:** ack (or commit) **before** processing. A crash after the ack loses the message. Fine for metrics sampling, never for payments.
- **At-least-once:** process **then** ack. A crash after processing but before the ack means redelivery, so a duplicate. This is the default everywhere.
- **Exactly-once:** impossible as a pure network guarantee, but achievable as an **effect**: at-least-once delivery plus idempotent or transactional processing.

```
At-most-once:   receive → ACK → process     (crash here loses it)
At-least-once:  receive → process → ACK     (crash here duplicates it)
Effectively-once: at-least-once + dedupe/idempotent write in the same transaction
```

### Say it
> **30 seconds** — In practice everything is at-least-once, so I design consumers to be idempotent. "Exactly-once" really means exactly-once *effect*: either the broker supports transactions inside its own boundary, like Kafka's consume-transform-produce, or I dedupe on a message or business ID in the same database transaction as the side effect.

### Deep dive
- **Kafka exactly-once** covers Kafka-to-Kafka only: idempotent producer + transactions + `read_committed` consumers. The moment you write to Postgres or call an API, you're back to at-least-once plus idempotency.
- **SQS FIFO** dedupes sends within a 5-minute window using a deduplication ID. That stops duplicate *sends*; it doesn't stop a consumer processing twice if it fails to delete in time.
- **The two generals problem** is why the network can't promise exactly-once: the sender can never be sure the last acknowledgement arrived.

### Traps
- Claiming "Kafka gives exactly-once" without the boundary caveat. Interviewers love this one.
- Using at-most-once by accident: auto-commit in Kafka commits on a timer, possibly before your async processing finished.

## Idempotency: the real answer to duplicates

### Understand
An operation is idempotent if doing it twice has the same effect as doing it once. Since duplicates are guaranteed, idempotency is what makes them harmless.

### How it works (four techniques)
1. **Natural idempotency:** `SET status = 'SHIPPED'` is idempotent; `balance = balance - 10` is not. Prefer absolute writes over relative ones.
2. **Dedupe table (inbox pattern):** store processed message IDs with a unique constraint, in the **same transaction** as the business change:

```sql
BEGIN;
INSERT INTO processed_messages (message_id) VALUES ('evt-123');  -- fails on duplicate
UPDATE accounts SET balance = balance - 10 WHERE id = 42;
COMMIT;
```
3. **Upsert with a business key:** `INSERT … ON CONFLICT (order_id) DO UPDATE …`.
4. **Version or sequence checks:** apply an event only if `event.version > row.version` (also fixes out-of-order delivery).

For HTTP, clients send an **`Idempotency-Key`** header; the server stores the key with the response and returns the stored response on a retry.

> **From your work** — Your Scope 3 consumer deduplicated on offset IDs, and the anomaly service's recompute was idempotent: it replays users' "mark as normal" overrides after recalculating, so running it twice gives the same result. Use both as your idempotency examples.

### Traps
- Checking "have I seen this ID?" and then writing in a **separate** step. Two concurrent duplicates both pass the check. The check and the write must be atomic (unique constraint, or same transaction).
- Dedupe tables growing forever: expire entries after the broker's maximum redelivery window.

## Ordering

### Understand
Global ordering means one sequence through one thing, which means no parallelism. Real systems order **per key** (per order, per account, per device) and process different keys in parallel.

- **Kafka:** ordered within a partition; same key → same partition.
- **SQS FIFO:** ordered within a message group ID.
- **SQS standard, SNS, EventBridge:** no ordering guarantee.
- **RabbitMQ:** ordered per queue with a single consumer; competing consumers or requeues break it.

### Deep dive: what breaks ordering
- **Retries:** message 1 fails and is retried after message 2 succeeds. Fixes: block the key until it succeeds (Kafka: pause the partition), or version checks so stale events are ignored.
- **Parallel processing inside one consumer:** a thread pool over one partition loses order unless you shard work by key onto threads.
- **Producer retries:** without idempotence, Kafka could reorder when `max.in.flight.requests.per.connection > 1`. The idempotent producer (default since Kafka 3.0) fixes this for up to 5 in-flight requests.
- **Repartitioning:** adding Kafka partitions changes `hash(key) % partitions`, so a key's new events go to a different partition than its old ones.

> **Rule of thumb** — Ask "ordered relative to what?" The answer is almost always "per entity", and that's your partition key or message group ID.

## Retries, backoff and dead-letter queues

### Understand
Failures are either **transient** (timeout, throttling, a deploy in progress) or **permanent** (bad payload, a bug, missing reference data). Retrying transient errors fixes them; retrying permanent ones forever blocks the queue: the **poison message** problem.

### How it works
- **Exponential backoff with jitter:** wait `random(0, base × 2^attempt)` capped at a maximum. Jitter stops thousands of clients retrying in lockstep (a thundering herd).
- **Bounded attempts:** after N tries, move the message to a **dead-letter queue (DLQ)** with its error details, and alert.
- **Retry tiers (Kafka):** `orders` → `orders.retry.1m` → `orders.retry.10m` → `orders.dlt`. Each retry topic's consumer waits until the message is old enough. This keeps the main partition flowing.
- **SQS:** the redrive policy with `maxReceiveCount` moves the message to a DLQ automatically; DLQ redrive moves it back once fixed.

```
main queue ──fail──► (visibility timeout / backoff) ──► retry ... ──after N──► DLQ ──► alert + inspect
                                                                              └──fix──► redrive to main
```

### Say it
> **2 minutes** — I classify errors first. Transient errors get retried with exponential backoff and jitter, with a cap on attempts. Permanent errors, like a validation failure, go straight to the DLQ: retrying them only wastes capacity and, in an ordered system, blocks everything behind them. The DLQ isn't a bin; it's an operational queue with an alarm on its depth, a runbook, and a redrive tool so we can replay after a fix. In Kafka, where one stuck message blocks its partition, I'd use tiered retry topics so the main topic keeps moving, accepting that this breaks strict per-key ordering. If ordering matters more, I pause just that partition and retry in place.

### Traps
- A DLQ with no alarm: messages silently rot there.
- Retries without idempotency: every retry risks a duplicate side effect.
- Retrying at every layer (client, gateway, service, SDK): 3 × 3 × 3 = 27 attempts against a struggling service. Retry in one place and use **retry budgets**.

## The dual-write problem and the transactional outbox

### Understand
Your service must update its database **and** publish an event. If you write to the DB then publish, a crash in between loses the event. If you publish then write, a crash publishes an event for something that never happened. You can't put Postgres and Kafka in one transaction.

### How it works
**Transactional outbox:** write the event into an `outbox` table in the **same DB transaction** as the business change. A separate relay publishes outbox rows to the broker and marks them sent, either by polling (`SELECT … FOR UPDATE SKIP LOCKED`) or by **change data capture** (Debezium reading the Postgres WAL).

```
BEGIN
  UPDATE orders SET status='PAID' …
  INSERT INTO outbox(aggregate_id, type, payload) …
COMMIT
         outbox ──(poller or Debezium CDC)──► Kafka ──► consumers (idempotent!)
```

The relay can publish a row twice (crash after publish, before marking), so consumers must still be idempotent. The **inbox pattern** is the consumer-side mirror: record the message ID in the same transaction as the effect.

> **From your work** — You used Spring's `@TransactionalEventListener(AFTER_COMMIT)` with async handlers for supplier ranking. That avoids acting on rolled-back data, but it is **not** an outbox: if the pod dies after commit and before the listener runs, the event is lost. Your reconciliation crons and retrigger status were the safety net. Saying this unprompted shows real depth.

<details class="q"><summary>Scenario: users occasionally see an order marked paid, but no confirmation email ever arrives. Diagnose it.</summary>

Classic dual write. The service commits the payment and then publishes `OrderPaid`; occasionally the publish fails (broker timeout, pod restart in the gap) and nothing retries it. Fix with a transactional outbox: insert the event in the same transaction, relay it with Debezium or a poller, and make the email consumer idempotent on the event ID so relay retries don't send two emails. Add a reconciliation check (paid orders with no `email_sent` after 10 minutes) as a detective control.

</details>

## Handling consumer failure and slow consumers

When consumers fall behind, the backlog grows. The response is always in this order:

1. **Observe:** queue depth or consumer lag, plus processing time per message and error rate. Is the producer rate up, or did consumer throughput drop?
2. **Scale consumers:** more instances (SQS: unlimited; Kafka: up to the partition count). Autoscale on lag or depth (KEDA).
3. **Make each consumer faster:** batch DB writes, avoid per-message round trips, raise concurrency within the instance (keyed by entity to keep ordering), cache reference data.
4. **Protect downstream:** don't let more consumers flatten the database. Cap concurrency, use connection pools sized for the total.
5. **Shed or defer:** route low-priority traffic to a separate queue, sample analytics events, or let the queue absorb the burst if the SLA allows.

> **From your work** — Your Kafka listener used a semaphore: when all processing slots were busy it stopped polling, so the backlog stayed in Kafka as consumer lag instead of piling up in memory. KEDA then scaled pods on that lag. That's back-pressure done properly: bounded memory, an honest signal, and autoscaling on it.
