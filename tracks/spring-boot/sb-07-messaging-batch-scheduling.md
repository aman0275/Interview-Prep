# Messaging, batch and scheduling in Spring Boot: Spring Kafka, SQS, @Scheduled and Spring Batch
<!-- day: 5 | short: Messaging, batch, scheduling -->

Most real Spring Boot services do work outside HTTP requests: consuming Kafka or SQS messages, running scheduled jobs, and processing large files in batches. This is where your strongest production stories live, and where interviewers dig into delivery semantics, error handling, retries, idempotency, concurrency and graceful shutdown. The core track covers [Kafka](#02-kafka) and [SQS](#03-aws-messaging) as systems; this module is about using them correctly from Spring.

## Spring Kafka: the moving parts

```flow
title: Spring Kafka consumer internals
k: Kafka partitions [queue]
cf: ConsumerFactory\n(group, deserializers)
lc: Listener container\n(concurrency = N threads)
c: KafkaConsumer per thread\npoll loop
l: @KafkaListener method
eh: DefaultErrorHandler\nretry, backoff [worker]
dlt: Dead-letter topic [queue]
k -> lc
cf -> lc
lc -> c
c -> l : records
l -> eh : exception
eh -> dlt : retries exhausted
```

- **`ProducerFactory` / `KafkaTemplate`:** send records; configure `acks=all`, `enable.idempotence=true` (default in modern clients), retries, `linger.ms` and `batch.size` for throughput, compression.
- **`ConsumerFactory` + `ConcurrentKafkaListenerContainerFactory`:** creates **listener containers**. Each container runs `concurrency` consumer threads; each thread owns a `KafkaConsumer` and its poll loop. Threads beyond the partition count sit idle.
- **`@KafkaListener`:** your handler, invoked on the container thread with a record, a batch, or `ConsumerRecord` plus headers.

```java
@KafkaListener(topics = "scope3-rows", groupId = "ingestion", concurrency = "1",
               properties = {"max.poll.records=1", "max.poll.interval.ms=7200000"})
void onRows(ConsumerRecord<String, String> rec, Acknowledgment ack) throws InterruptedException {
    slots.acquire();                    // back-pressure: block polling while all slots are busy
    ack.acknowledge();                  // ack once a slot is held (at-most-once per pod)
    executor.execute(() -> {
        try { processor.process(decode(rec.value())); }
        finally { slots.release(); }
    });
}
```

### Ack modes and delivery semantics

| Ack mode | When the offset is committed | Semantics |
|---|---|---|
| `BATCH` (default) | After all records from a poll are processed | At-least-once |
| `RECORD` | After each record | At-least-once, more commits |
| `MANUAL` / `MANUAL_IMMEDIATE` | When you call `ack.acknowledge()` | Whatever you design |
| Auto-commit (`enable.auto.commit=true`) | On a timer, regardless of processing | Can lose or duplicate; avoid |

- **At-least-once** (commit after processing) is the default and the usual choice; make handlers **idempotent**.
- **At-most-once** (commit before processing) avoids duplicates but needs another recovery path for messages lost mid-processing.

> **From your work** — Your listener acks once a processing slot is held, which is at-most-once per pod, and that was a deliberate trade-off: with 1–2 hour file jobs, ack-after-processing would mean redelivery of hour-long work after a crash and **duplicate risk in accounting tables**. Recovery instead goes through a **DB-driven retrigger endpoint and a reconciliation cron** that reprocess incomplete uploads by reference ID. Be ready for the follow-up "why not exactly-once?": writes go to Postgres, not Kafka, so you'd need idempotent writes keyed by row identity; the offset-ID dedup map was in-memory only, and a durable processed-message table is the next step.

### Long-running work and rebalances
- If processing between polls exceeds `max.poll.interval.ms` (default 5 minutes), the broker considers the consumer dead and **rebalances**, reassigning its partitions; the work may be redone elsewhere.
- Options: raise `max.poll.interval.ms` and lower `max.poll.records`; hand work to an executor and pause the container (`container.pause()`) or block polling with a semaphore; use cooperative-sticky assignment to reduce rebalance disruption.

> **From your work** — Your settings were concurrency 1, `max-poll-records` 1 and `max.poll.interval` of 2 hours, so long file jobs never triggered rebalances, plus a semaphore so the listener stops polling when all slots are busy. That keeps the backlog in Event Hubs as lag, which is what KEDA scales on.

### Error handling, retries and dead letters
- **`DefaultErrorHandler`** (Spring Kafka 2.8+): on exception, seeks back and redelivers with a `BackOff` (fixed or exponential), then calls a **recoverer**, typically `DeadLetterPublishingRecoverer` which publishes to `<topic>.DLT` with exception headers.
- **Classify exceptions:** non-retryable ones (deserialisation errors, validation failures, `IllegalArgumentException`) go straight to the DLT (`addNotRetryableExceptions`); transient ones (timeouts, 503s) retry.
- **Blocking retries** hold up the partition (ordering preserved, throughput lost). **Non-blocking retries** with `@RetryableTopic` send the message to retry topics with delays (`topic-retry-0`, `-1`, then `-dlt`), so the main partition keeps flowing, but **ordering per key is lost**.
- **Poison pills:** a record that can't be deserialised would loop forever; use `ErrorHandlingDeserializer` so it reaches the error handler and the DLT.
- Monitor DLT size and build a replay path (a tool or endpoint that republishes fixed messages).

```java
@Bean
DefaultErrorHandler errorHandler(KafkaTemplate<Object, Object> template) {
    var recoverer = new DeadLetterPublishingRecoverer(template);
    var handler = new DefaultErrorHandler(recoverer, new ExponentialBackOffWithMaxRetries(3));
    handler.addNotRetryableExceptions(ValidationException.class, DeserializationException.class);
    return handler;
}
```

### Idempotent consumers
- Dedupe by a **business key or message ID** stored durably: insert into `processed_messages(message_id)` in the **same transaction** as the side effects; a duplicate violates the unique key and is skipped.
- Or make writes naturally idempotent: upserts keyed by business identity, conditional updates, "set state to X" rather than "increment".

### Transactions and exactly-once
- Kafka transactions (`transactional.id`, `KafkaTransactionManager`) make **consume → produce** atomic within Kafka (read-process-write with offsets committed in the same transaction, consumers using `isolation.level=read_committed`).
- They do **not** make a database write atomic with Kafka. For DB + Kafka, use the **outbox pattern** (write the event to an outbox table in the DB transaction; a relay or Debezium CDC publishes it) and idempotent consumers.

### Producing safely
- `kafkaTemplate.send()` is asynchronous; handle the returned `CompletableFuture` (log and count failures), or you lose messages silently.
- Key by the entity whose order matters (order ID), so its events land in one partition.
- Batch on the producer for throughput; compress large payloads.

> **From your work** — Your `KafkaBatchMessageProducer` batched per key and flushed on size (500) or on a timer, sent JSON → GZIP → Base64 payloads, and **merged a failed flush back into the pending batch** instead of dropping it. On the SQS side you batched messages too (batch size moved from 500 to 50). Good follow-up: why smaller batches can be better (message size limits, faster partial progress, less rework on failure).

## SQS with Spring Cloud AWS
- `@SqsListener("queue-name")` with Spring Cloud AWS 3.x; message acknowledgement deletes the message (on success by default).
- **Visibility timeout:** a received message is hidden; if not deleted before it expires, it's redelivered. Set it longer than processing time, or extend it during long work.
- **Redrive policy:** after `maxReceiveCount` failures, SQS moves the message to a **DLQ**. Alarm on DLQ depth.
- Standard queues are at-least-once and unordered: idempotent handlers again. FIFO queues give ordering per message group and deduplication within 5 minutes, at lower throughput.
- Concurrency: `maxConcurrentMessages`, `maxMessagesPerPoll`; long polling (`waitTimeSeconds=20`) to cut empty receives.

> **From your work** — You built an SQS listener/producer and a **generic per-queue concurrency limiter** (for example 10 permits for LCA sensitivity jobs), and the Scope 3 analyser runs as an SQS-driven worker. KEDA scaled pods on Kafka lag **plus SQS queue depth**. Tie it together: the queue holds the backlog, permits cap work per pod, and the autoscaler adds pods when the backlog grows.

## Scheduling: @Scheduled and running it once across pods
```java
@EnableScheduling
@Configuration class SchedulingConfig {}

@Component
class AnomalyJob {
    @Scheduled(cron = "0 0 2 * * *", zone = "UTC")          // explicit zone
    @SchedulerLock(name = "anomaly-daily", lockAtMostFor = "PT2H", lockAtLeastFor = "PT5M")
    void runDaily() { anomalyService.detectForAllCompanies(); }
}
```
- By default all `@Scheduled` methods share **one scheduler thread**: a slow job delays every other job. Configure `spring.task.scheduling.pool.size` or virtual threads.
- **Every replica runs every schedule.** With 7 pods, a daily job runs 7 times. Fix with a distributed lock: **ShedLock** (a row in a DB table or a Redis key), a Postgres advisory lock, leader election (Kubernetes lease), or move the job out of the app into a Kubernetes **CronJob** or EventBridge Scheduler.
- Make jobs **idempotent and resumable**: they may run twice (lock expiry) or be killed mid-way (deploys). Process in chunks and record progress.
- Use explicit time zones and avoid scheduling everything at midnight (load spikes).

> **From your work** — You've run several `@Scheduled` jobs: the daily anomaly-detection cron with consolidated email alerts, a BAU refresh cron for target trajectories, the Scope 3 reconciliation cron, and an unlock cron for locked accounts. A good discussion point is making each safe with multiple pods: a lock (you used Postgres advisory locks elsewhere for cross-pod exclusivity) or an external scheduler, plus idempotent recompute (your anomaly recompute replays analysts' "mark as normal" overrides).

## Spring Batch: large, restartable jobs
- **Job → Steps → chunk-oriented processing:** an `ItemReader` reads items, an `ItemProcessor` transforms or filters, an `ItemWriter` writes a chunk (e.g. 500) in one transaction.
- **`JobRepository`** stores job and step executions in database tables, so a failed job **restarts from the last committed chunk**, not from the beginning.
- **Skip and retry policies** per exception type (skip bad rows up to a limit and log them; retry transient failures).
- **Scaling:** multi-threaded steps, partitioning (split by key range across threads or pods), remote chunking.
- Good fit: nightly imports, exports, reprocessing millions of rows, regulatory reports. Heavier than a hand-rolled loop, but you get restartability, metrics and auditability for free.

| Need | Simplest fit |
|---|---|
| React to events continuously | Kafka/SQS listener |
| Run something on a timetable | `@Scheduled` + ShedLock, or a Kubernetes CronJob |
| Process a big dataset reliably with restart | Spring Batch (or a chunked job with progress tracking) |
| Long-running file jobs triggered by uploads | Queue + worker with progress state (your pattern) |

## Graceful shutdown for consumers
- On SIGTERM: stop polling, finish or hand back in-flight messages, commit offsets for completed work, then exit. Listener containers are `SmartLifecycle` beans and stop in phase order; `spring.lifecycle.timeout-per-shutdown-phase` bounds the wait.
- Long jobs need a longer `terminationGracePeriodSeconds` or must be resumable.

> **From your work** — ScaleDownGuard (a `SmartLifecycle` bean) pauses the Kafka and SQS listeners, acquires all semaphore permits and drains in-flight file jobs for up to 7,200 s, with the pod's grace period at 7,320 s so Kubernetes and Karpenter never force-kill a job mid-file.

## Say it

> **30 seconds** — Spring Kafka runs listener containers with N consumer threads, each with its own poll loop. I commit after processing for at-least-once and make handlers idempotent, use DefaultErrorHandler with backoff, non-retryable exception classification and a dead-letter topic, and the outbox pattern when a database write and an event must agree. For SQS I tune visibility timeouts and use redrive to a DLQ. Scheduled jobs get a distributed lock so they run once across replicas, and big restartable work goes to Spring Batch or a chunked job with progress tracking.

> **2 minutes** — In our ingestion service, a listener with concurrency 1, one record per poll and a two-hour poll interval handed each file job to an executor guarded by a semaphore, so polling stopped when all slots were busy and the backlog stayed in the broker as lag for KEDA. We acked once a slot was held, at-most-once per pod, because redelivering hour-long jobs risked duplicate accounting rows; recovery came from a database retrigger and a reconciliation cron. In a fresh design I'd usually go at-least-once with an idempotent consumer: a processed-messages table written in the same transaction as the side effects. Errors go through DefaultErrorHandler: exponential backoff for transient failures, straight to a DLT for validation and deserialisation errors via ErrorHandlingDeserializer, and non-blocking retry topics only where ordering per key doesn't matter. When the database and Kafka must agree, I use an outbox. For SQS the equivalents are visibility timeout, redrive to a DLQ and per-queue concurrency limits. Scheduled jobs run on every replica unless locked, so ShedLock or an advisory lock, or a Kubernetes CronJob. And shutdown drains through SmartLifecycle before the pod's grace period runs out.

## Scenarios

<details class="q"><summary>A consumer keeps processing the same message and the partition is stuck. What's happening and how do you fix it?</summary>

A poison message fails every time and the error handler keeps seeking back to it (infinite blocking retry), or deserialisation fails before your code runs. Fix: `ErrorHandlingDeserializer` so bad payloads reach the error handler, a bounded `BackOff`, non-retryable exception classification, and a `DeadLetterPublishingRecoverer` so the message moves to a DLT and the partition continues. Alert on DLT traffic and provide a replay tool.
</details>

<details class="q"><summary>Your consumer group keeps rebalancing and lag grows. Logs mention `max.poll.interval.ms`. Explain.</summary>

Processing a poll's batch takes longer than `max.poll.interval.ms`, so the broker evicts the consumer and rebalances; the partition moves, work restarts elsewhere, and it repeats. Fix: lower `max.poll.records`, speed up processing, raise the interval for genuinely long jobs, or hand work off and pause the container while busy. Use cooperative-sticky assignment to reduce disruption, and watch rebalance metrics.
</details>

<details class="q"><summary>A daily report email is sent seven times. Why, and what are the options?</summary>

The `@Scheduled` job runs on every replica (7 pods). Options: ShedLock or a Postgres advisory lock so one instance runs it; leader election; or move scheduling outside the app (Kubernetes CronJob, EventBridge Scheduler) calling an idempotent endpoint or starting a job. Also make the job idempotent (record "report for date D sent") so a rare double run doesn't duplicate emails.
</details>

<details class="q"><summary>You must update Postgres and publish an event, and they must never disagree. What do you do?</summary>

Don't publish to Kafka inside the DB transaction (the transaction can roll back after the send, or the send can fail after commit). Write the event to an outbox table in the same transaction as the business change; a relay (polling or Debezium CDC) publishes it and marks it sent; consumers are idempotent because the relay is at-least-once. Kafka transactions alone don't cover the database.
</details>

## Traps

- Auto-commit with slow processing.
- Ignoring the future from `KafkaTemplate.send()`.
- Infinite blocking retries on poison messages.
- Non-blocking retry topics where ordering matters.
- `@Scheduled` jobs without a distributed lock.
- Visibility timeout shorter than processing time.
- "Exactly-once" claims for database side effects.
- Unbounded in-memory queues between listener and workers.
