# Apache Kafka

## Understand

Kafka solves one problem: **moving large volumes of events between many systems, durably, in order, with replay.** Before Kafka, every system pair had its own integration and data was lost or duplicated in between. Kafka makes the event stream itself the shared source of truth: producers append, any number of consumers read independently, and nothing is deleted just because someone read it.

Think of it as a **commit log as a service**: an append-only file per partition, replicated across machines, that consumers read by position.

## How it works

```
                  Topic "orders" (3 partitions, replication factor 3)
Producer ──key=order-42──► hash(key) % 3 = P1
                                                     Broker 1      Broker 2      Broker 3
                                              P0:    LEADER        follower      follower
                                              P1:    follower      LEADER        follower
                                              P2:    follower      follower      LEADER

Consumer group "billing":    C1 ◄─ P0, P1      C2 ◄─ P2
Consumer group "analytics":  A1 ◄─ P0, P1, P2  (independent offsets, same data)
```

### The building blocks
- **Broker:** a server storing partitions. A cluster has many.
- **Topic:** a named stream, like a table of events.
- **Partition:** an ordered, append-only log. The unit of parallelism, ordering and replication. Each record gets a sequential **offset**.
- **Segment:** a partition is stored as segment files (for example 1 GB each) with an index. Retention deletes whole old segments, which is cheap.
- **Leader and followers:** each partition has one leader handling reads and writes; followers replicate it. Followers that are caught up form the **ISR (in-sync replicas)**.
- **Controller:** manages metadata (leaders, ISR changes). Since Kafka 4.0 (2025), metadata lives in Kafka itself through **KRaft**, a Raft-based quorum; ZooKeeper is gone.
- **Producer:** batches records per partition and sends them to the leader.
- **Consumer group:** consumers sharing a `group.id`. Each partition is assigned to **exactly one** consumer in the group. Different groups are independent.
- **Offsets:** each group commits its position per partition to the internal `__consumer_offsets` topic.

### Writing a record
1. The producer serialises the key and value, and the partitioner picks a partition: `murmur2(key) % numPartitions`. Records with no key use the **sticky partitioner** (fill a batch for one partition, then switch), which gives bigger batches.
2. Records accumulate in a per-partition batch until `batch.size` fills or `linger.ms` passes, then the batch is compressed (lz4, zstd, snappy, gzip) and sent.
3. The leader appends to its log (in the OS page cache, not necessarily fsynced). Followers fetch and append.
4. With `acks=all`, the leader replies once all ISR members have the record. The **high watermark** advances; consumers only see records below it.

### Why Kafka is so fast
- **Sequential disk I/O:** appends and sequential reads are fast even on spinning disks.
- **The OS page cache** serves recent data from memory, so consumers that keep up never touch disk.
- **Zero-copy (`sendfile`):** bytes go from the page cache to the network socket without entering user space (when TLS isn't used).
- **Batching and compression** end to end: the broker stores the producer's compressed batch as is.
- **Dumb broker, smart client:** the broker doesn't track per-message state; consumers track their own offset.

## In production

A ride-hailing platform publishes `location-updates` keyed by `driverId` at 200,000 events per second across 120 partitions. Three consumer groups read it: the matching service (real-time), a fraud detector, and a Kafka Connect sink writing to S3 for analytics. When the matching service deploys a buggy version, they fix it and **reset the group's offsets** to 10 minutes ago to reprocess. Nothing upstream changes.

> **From your work** — In the Scope 3 ingestion pipeline, files arriving over SFTP or HTTP were parsed into rows, and a batching producer grouped them per key (flushing at 500 rows or on a timer), compressed them (JSON → GZIP → Base64), and merged failed batches back for retry. The consumer used manual acknowledgement, deduplicated by offset ID, isolated failures per emission category, and used a semaphore for back-pressure. Because jobs ran 1–2 hours, you set `max.poll.records=1`, concurrency 1 and `max.poll.interval.ms` to 2 hours so long jobs didn't trigger rebalances. This ran on **Azure Event Hubs' Kafka endpoint**.

## Say it

> **30 seconds** — Kafka is a distributed, replicated, append-only log. Topics are split into partitions spread across brokers; producers append, and consumers read at their own pace by tracking offsets. Data stays for a retention period, so many consumer groups can read the same stream independently and replay it. You get ordering per partition, horizontal scale through partitions, and durability through replication.

> **2 minutes** — Each partition has a leader broker and followers; with replication factor 3, `acks=all` and `min.insync.replicas=2`, a write is acknowledged only when at least two replicas have it, so losing one broker loses nothing. Producers pick a partition by hashing the key, so all events for, say, one order stay in order. Consumers form groups; each partition goes to one consumer in the group, so parallelism is capped by the partition count, and when consumers join or leave there's a rebalance. Consumers commit offsets after processing, which gives at-least-once delivery, so processing must be idempotent. Kafka is fast because it's sequential I/O through the page cache with batching, compression and zero-copy. The operational things you watch are consumer lag, under-replicated partitions, rebalance frequency and disk usage.

## Deep dive

### Durability settings that matter

| Setting | Safe value | Why |
|---|---|---|
| `replication.factor` | 3 | Survive one broker failure with room for maintenance |
| `min.insync.replicas` | 2 | A write needs at least 2 copies, otherwise the producer gets `NotEnoughReplicas` |
| `acks` (producer) | `all` | Leader waits for the ISR, not only itself |
| `unclean.leader.election.enable` | false | Never elect an out-of-date replica as leader (it would silently lose data) |
| `enable.idempotence` | true (default since 3.0) | Broker dedupes producer retries using producer ID + sequence numbers |

`acks=1` is faster but loses data if the leader dies before followers copy the record. `acks=0` is fire and forget.

### Idempotent producer and transactions
- **Idempotent producer:** each producer gets a producer ID; each batch carries a per-partition sequence number. The broker rejects duplicates and out-of-order sequences, so retries can't duplicate or reorder (with up to 5 in-flight requests).
- **Transactions:** a `transactional.id` lets a producer write to several partitions **and commit consumer offsets** atomically. Consumers with `isolation.level=read_committed` skip aborted records. This is how Kafka Streams achieves exactly-once for consume → transform → produce.
- **Boundary:** this exactly-once ends at Kafka. Writing to a database is outside the transaction.

### Consumer groups and rebalancing
- The **group coordinator** (a broker) tracks members by heartbeat. If a consumer misses `session.timeout.ms` (heartbeats) or doesn't call `poll()` within `max.poll.interval.ms` (processing too slow), it's kicked out and its partitions are reassigned.
- **Eager rebalancing** (old): everyone stops and gives up all partitions, a "stop the world" pause.
- **Cooperative incremental rebalancing** (`CooperativeStickyAssignor`): only the partitions that move are revoked.
- **Static membership** (`group.instance.id`): a restarting pod gets its partitions back without a rebalance if it returns within the session timeout, which is great for rolling deploys on Kubernetes.
- **The new consumer protocol** (KIP-848, generally available in Kafka 4.0) moves assignment to the broker and makes rebalances incremental and far less disruptive.

### Offsets and commit strategies
- **Auto-commit** (`enable.auto.commit=true`) commits every 5 seconds on `poll()`. If you hand records to another thread, you can commit before processing finishes, which is at-most-once by accident.
- **Manual commit after processing** gives at-least-once. Commit per batch, not per record, for throughput.
- **Offset reset** (`auto.offset.reset=earliest|latest`) applies only when a group has no committed offset.
- **Replay:** `kafka-consumer-groups --reset-offsets --to-datetime …` for an existing group, or start a new group.

### Partitions: how many?
- Throughput: if one consumer handles 5 MB/s and you need 100 MB/s, you need at least 20 partitions, plus headroom for growth (for example 2×).
- **You can add partitions but never remove them**, and adding them remaps keys (breaking per-key order across the change). Over-provision moderately at creation.
- Too many partitions cost: more open files, slower leader elections, more memory in clients, longer rebalances. Thousands per broker is fine on modern Kafka; hundreds of thousands per cluster needs care.
- **Hot partitions:** a skewed key (one huge customer) overloads one partition. Fixes: salt the key (`customerId#N`) when per-key ordering isn't needed, or give heavy tenants their own topic.

### Consumer lag
Lag = log end offset − committed offset, per partition. Watch both **lag** and **lag in time** (how old is the oldest unprocessed record). Growing lag means consumers are slower than producers; a sudden lag on one partition means a hot key or a stuck message.

### Retention and compaction
- **Delete policy:** keep data for `retention.ms` (for example 7 days) or `retention.bytes`.
- **Compact policy:** keep at least the **latest value per key**; older values are cleaned up. A `null` value is a **tombstone** that deletes the key. Used for changelogs and state, such as the latest customer profile.
- **Tiered storage** (KIP-405, production ready in Kafka 3.9): old segments move to object storage like S3, so brokers keep only the hot tail on local disk. Long retention becomes cheap.

### The ecosystem
- **Kafka Connect:** source and sink connectors (Debezium for CDC, S3 sink, JDBC). Includes a DLQ for sink connectors.
- **Schema Registry:** Avro, Protobuf or JSON Schema with compatibility rules (backward, forward, full) so producers can't break consumers.
- **Kafka Streams / Flink:** stateful stream processing: joins, windows, aggregations.
- **Managed:** Amazon MSK (and MSK Serverless), Confluent Cloud, Azure Event Hubs (Kafka protocol), Redpanda (Kafka API, C++, no JVM).
- **Share groups** (KIP-932, "queues for Kafka", early access in 4.0): queue-style consumption where several consumers share one partition with per-message acknowledgement. Worth naming to show you're current; don't build on it yet.

### Event Hubs vs real Kafka (your environment)
Event Hubs speaks the Kafka protocol but isn't Kafka. Partition counts are fixed at creation on some tiers, consumer-group counts are capped by tier, Kafka transactions and compaction support depend on tier and have historically been limited, and you don't tune brokers. Know this in case they probe.

## Compare
See the *RabbitMQ, Redis Streams and the big comparison* module for the full Kafka vs SQS vs RabbitMQ matrix. The short version:

| Need | Pick |
|---|---|
| Replay, many independent consumers, per-key order, very high throughput | Kafka |
| Simple work queue, zero operations, scales automatically | SQS |
| Complex routing, per-message acks, priorities, request/reply | RabbitMQ |
| AWS-native streaming with less operational work than Kafka | Kinesis Data Streams |

## Scenarios

<details class="q"><summary>Consumers are slower than producers and lag keeps growing. Walk me through it.</summary>

1. **Confirm the pattern.** Is lag growing on all partitions (consumers too slow overall) or one (hot key or a poison message)? Did the produce rate rise, or did processing time per record rise (a slow database, a downstream API)?
2. **If one partition:** check for a stuck record retrying forever. Move it to a DLT and continue. If it's a hot key, consider salting or a dedicated topic.
3. **If all partitions:** scale consumers up to the partition count. If you're already at the partition count, add partitions (accepting key remapping) or make each consumer faster.
4. **Make consumers faster:** batch writes to the database, process records concurrently inside a consumer while keeping per-key order (hash the key to a worker thread), cache lookups, remove synchronous calls per record.
5. **Protect downstream:** more consumers means more DB connections; check pool sizes and DB CPU before scaling.
6. **Prevent it:** alert on lag in time, autoscale consumers on lag (KEDA), and capacity-test at peak.

If the backlog is temporary and the SLA allows, it's fine to let Kafka absorb it: that's what the log is for. Retention must be longer than your worst catch-up time, or you lose data.

</details>

<details class="q"><summary>How do you guarantee per-customer ordering while processing 50,000 events per second?</summary>

Key by `customerId` so each customer's events land in one partition. Size partitions for throughput (for example, 50 partitions if each consumer handles about 1,000/s, with headroom). Inside a consumer, use a pool of worker threads and route each record to `hash(customerId) % threads` so one customer is always on one thread. Commit offsets only up to the lowest offset completed across threads. Make sure the idempotent producer is on so retries don't reorder, and handle failures for a key by retrying in place (or parking that key) rather than skipping ahead.

</details>

<details class="q"><summary>A deploy causes a rebalance storm: lag spikes every time pods restart. Fix it.</summary>

Rolling restarts trigger a rebalance per pod. Use **static membership** (`group.instance.id` set to the pod name, for example through a StatefulSet) with a session timeout longer than a restart, switch to the **cooperative sticky assignor** (or the KIP-848 protocol on 4.x), and make sure processing per poll stays well inside `max.poll.interval.ms`, so slow batches don't get consumers kicked out. Add a `preStop` hook so consumers leave the group cleanly and commit their offsets before shutting down.

</details>

<details class="q"><summary>You must process each payment event exactly once and write the result to Postgres.</summary>

Kafka transactions don't cover Postgres, so use at-least-once delivery plus idempotency in the database. In one Postgres transaction: insert the event ID into a `processed_events` table with a unique constraint, apply the business change, and optionally **store the Kafka offset in Postgres too**. On startup, seek to the stored offset. Duplicates fail the unique insert and are skipped. This gives exactly-once *effect* without distributed transactions.

</details>

<details class="q"><summary>Should you use one topic per event type or one topic per entity?</summary>

If consumers need ordering **across** event types for the same entity (`OrderCreated` before `OrderPaid` before `OrderShipped`), they must be on the **same topic and partition**, so use one topic per entity (`orders`) keyed by `orderId`, with the event type in a header or the schema. Separate topics per type are simpler for consumers who only care about one type, but you lose cross-type ordering. Most teams go per entity or per bounded context.

</details>

## Traps

- **"Adding consumers always increases throughput."** Not past the partition count: extra consumers sit idle.
- **"Kafka guarantees global ordering."** Only within a partition.
- **"Kafka is exactly-once."** Only Kafka-to-Kafka with transactions.
- **"Kafka deletes messages when they're consumed."** It deletes by retention or compaction, never by consumption.
- **Auto-commit with asynchronous processing** quietly gives at-most-once.
- **Forgetting `min.insync.replicas`:** `acks=all` with an ISR of 1 is as weak as `acks=1`.
- **Big messages:** Kafka's default max is about 1 MB. Store large payloads in S3 and send a reference (the claim-check pattern).
- **Long processing per poll** exceeds `max.poll.interval.ms` and causes endless rebalances: your 2-hour setting existed for exactly this reason.
