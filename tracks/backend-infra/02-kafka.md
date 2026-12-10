# Apache Kafka

## Understand

Kafka solves one problem: **moving large volumes of events between many systems, durably, in order, with replay.** Before Kafka, every system pair had its own integration and data was lost or duplicated in between. Kafka makes the event stream itself the shared source of truth: producers append, any number of consumers read independently, and nothing is deleted just because someone read it.

Think of it as a **commit log as a service**: an append-only file per partition, replicated across machines, that consumers read by position.

### The problem, before and after

Imagine an e-commerce company with an orders service. Billing, shipping, analytics, search and fraud detection all need to know when an order is placed.

- **Without Kafka:** the orders service calls five systems directly. If analytics is down, either the order fails or the event is lost. Adding a sixth consumer means changing and redeploying the orders service. Each pair has its own format, retry logic and failure modes: with N producers and M consumers you have up to N × M fragile integrations.
- **With Kafka:** the orders service writes one `OrderPlaced` event to the `orders` topic and is done. Each downstream system reads the topic at its own pace. If analytics is down for an hour, it resumes from where it stopped. A new consumer can be added next year and read history from the beginning (within retention). The orders service never knows who is listening.

> **Analogy** — Kafka is like a newspaper archive rather than a phone call. A phone call (a direct API call) needs both people available at the same time, and if you miss it the message is gone. A newspaper is printed once, kept in the archive, and every reader reads it when they like, from wherever they left off. Reading a page doesn't remove it for anyone else.

### What makes Kafka different from a queue

A traditional queue (SQS, RabbitMQ) *hands out* messages and deletes them once acknowledged: each message is work for one consumer. Kafka *keeps* messages for a retention period and lets each reader track its own position. That single design choice gives Kafka its superpowers: **many independent readers, replay, and ordering by position**. The price: Kafka doesn't track individual messages, so per-message retries, delays and priorities are your problem.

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

```flow
title: Kafka at a glance
dir: LR
p: Producers\n(orders service) [client]
t: Topic "orders"\nP0 · P1 · P2 [queue]
b: Consumer group\n"billing" [worker]
a: Consumer group\n"analytics" [worker]
s: Connect sink\n→ S3 [store]
p -> t : append (key = orderId)
t -> b : read own offsets
t -> a : read own offsets
t -> s : read own offsets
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

> **Rule of thumb** — When explaining Kafka on a whiteboard, build it up in this order: **record → partition (a log) → topic (a set of partitions) → broker (stores partitions) → replication (leader, followers, ISR) → producer (picks a partition) → consumer group (splits partitions) → offsets (where each group is)**. Each block answers a problem the previous one creates.

## The building blocks in depth

Each block below follows the same pattern: what it is, why it exists, how it works inside, and a line you can say in an interview.

### 1. Record (message)

**What:** the unit of data. A record has a **key** (optional), a **value** (the payload, any bytes), **headers** (key-value metadata, like HTTP headers), a **timestamp**, and, once written, an **offset**.

**Why each part exists:**
- The **key** decides which partition the record goes to, and therefore what it's ordered with. All events for `order-42` share a key, so they're in order relative to each other.
- The **value** is opaque to Kafka: JSON, Avro, Protobuf, anything. Kafka never parses it, which is part of why it's fast.
- **Headers** carry metadata without touching the payload: trace context (`traceparent`), event type, schema version, retry count.
- The **timestamp** is either when the producer created it (`CreateTime`, default) or when the broker appended it (`LogAppendTime`). Time-based retention and "reset offsets to 10 minutes ago" use it.

```
Record ─ key: "order-42"
       ─ value: {"type":"OrderPaid","amount":499,"currency":"INR"}
       ─ headers: traceparent=00-4bf9…, event-type=OrderPaid, schema-version=3
       ─ timestamp: 2026-12-09T10:14:03Z
       ─ offset: 18,234 (assigned by the broker, per partition)
```

**Size:** the default maximum is about 1 MB. Large payloads go to S3 with a reference in the record (the claim-check pattern).

> **Say it** — "A record is a key, a value, headers and a timestamp. The key decides the partition, and so the ordering; the value is opaque bytes, so Kafka never parses it; headers carry metadata like trace IDs."

### 2. Topic

**What:** a named category of records, such as `orders` or `payments`. Producers write to a topic; consumers subscribe to topics.

**Why:** to separate different streams so consumers only read what they care about, and so each stream can have its own settings: partition count, replication factor, retention, cleanup policy (delete or compact).

**How:** a topic is purely logical. Physically, it's just its partitions spread across brokers. "Writing to a topic" always means writing to one of its partitions.

**Design choice that comes up in interviews:** one topic per entity or bounded context (`orders`, carrying `OrderCreated`, `OrderPaid`, `OrderShipped`) keeps all events for an order in one ordered stream. One topic per event type is simpler for narrow consumers but loses ordering across types. (See the last scenario below.)

> **Say it** — "A topic is a named stream, like a table of events. It's logical: physically it's a set of partitions spread across brokers, and settings like retention and replication are per topic."

### 3. Partition

**What:** an **ordered, append-only, immutable log**. New records are always added at the end. Each record gets the next **offset** (0, 1, 2, …) within that partition.

**Why partitions exist (this is the key idea).** One log on one machine has limits: one disk's throughput, one machine's network, and only one reader per group could keep strict order. Splitting a topic into partitions gives three things at once:
- **Scale:** partitions are spread across brokers, so a topic's throughput and storage can exceed one machine.
- **Parallelism:** each partition can be read by a different consumer in a group, so 12 partitions allow up to 12 parallel consumers.
- **Ordering where it matters:** order is guaranteed *within* a partition. By choosing the key, you decide which records share a partition and therefore stay in order.

```
Partition P1 of "orders"
offset:   0        1        2        3        4        5   ← next write goes here (log end offset = 6)
        [o-42   ][o-17   ][o-42   ][o-99   ][o-42   ][o-17   ]
         Created  Created  Paid     Created  Shipped  Paid
                                   ▲
                       billing group has committed offset 3 (next to read)
```

**The trade-off:** there is **no ordering across partitions**. If `order-42` and `order-17` are in different partitions, a consumer may see `order-17`'s events first. That's fine, because you only need each order's events in order.

> **Analogy** — A topic with partitions is like a supermarket with several checkout lanes. Each lane serves customers strictly in arrival order, and more lanes mean more customers served at once. But there's no order between lanes: someone in lane 3 may finish before someone who arrived earlier in lane 1.

> **Say it** — "A partition is an ordered, append-only log, and it's the unit of everything in Kafka: parallelism, ordering and replication. Order is guaranteed only within a partition, so you choose the key so that records which must stay in order share a partition."

### 4. Offset

**What:** a record's position in its partition, a 64-bit number that only increases. It's assigned by the broker on append and never changes.

**Why:** offsets are how Kafka avoids tracking per-message state. Instead of the broker remembering "message X was delivered to consumer Y and acknowledged", each consumer group just remembers *one number per partition*: the next offset to read. That's tiny, cheap, and makes replay trivial: set the number back.

**Several offsets to know:**
- **Log end offset (LEO):** the offset the next record will get.
- **High watermark (HW):** the highest offset replicated to all in-sync replicas. Consumers can only read below it (explained under replication).
- **Committed offset:** where a consumer group will resume, stored per group and partition.
- **Lag:** log end offset (or HW) minus committed offset: how far behind a group is.

> **Say it** — "An offset is a record's position in its partition. Consumers track one offset per partition rather than the broker tracking every message, which is why Kafka is cheap to read from and why replay is just moving the offset back."

### 5. Segments and indexes (how a partition is stored)

**What:** a partition is a directory on a broker's disk. Inside, the log is split into **segment files**. Only the newest, the **active segment**, is written to; older ones are closed and read-only.

```
/var/kafka-logs/orders-1/
  00000000000000000000.log        ← records, offsets 0 … 1,048,575 (closed)
  00000000000000000000.index      ← sparse map: offset → byte position in .log
  00000000000000000000.timeindex  ← sparse map: timestamp → offset
  00000000000001048576.log        ← active segment, being appended
  00000000000001048576.index
  00000000000001048576.timeindex
```

The file name is the first offset in that segment. A new segment starts when the active one reaches `log.segment.bytes` (1 GB by default) or `log.roll.ms` (7 days by default).

**Why segments:**
- **Cheap retention:** deleting old data is "delete the oldest segment files", not rewriting a big file or deleting records one by one.
- **Fast lookups:** to read from offset 1,500,000, Kafka picks the segment by file name (binary search), then uses that segment's sparse `.index` to jump close to the byte position, then scans a few KB. No full scan.
- **Time-based seeks:** the `.timeindex` lets "give me records from 10:00" find the right offset quickly.

> **Say it** — "Each partition is stored as a series of segment files with sparse offset and time indexes. Retention just deletes whole old segments, which is why keeping or expiring huge amounts of data is cheap."

### 6. Broker and cluster

**What:** a broker is one Kafka server process. It stores partition replicas on its disks, serves produce and fetch requests for partitions it leads, and replicates partitions it follows. A **cluster** is a set of brokers working together.

**Why many brokers:** capacity (spread partitions so no machine holds everything) and fault tolerance (copies on different machines, ideally different availability zones).

**How clients find the right broker:** a client connects to any broker from its `bootstrap.servers` list and asks for **metadata**: which broker leads which partition. It then talks directly to each partition's leader. If leadership moves, requests fail with a "not leader" error, the client refreshes metadata and retries. There's no proxy or load balancer in the data path, which is why Kafka clients need network access to every broker.

**Rack awareness:** with `broker.rack` set (for example, to the AZ), Kafka places a partition's replicas in different racks, so losing one AZ never loses all copies. Consumers can also fetch from the replica in their own AZ (follower fetching), which cuts cross-AZ data-transfer cost on AWS.

> **Say it** — "A broker is a server that stores partition replicas. Clients bootstrap from any broker, fetch metadata, and then talk directly to each partition's leader, so there's no central proxy in the data path."

### 7. Replication: leader, followers, ISR and high watermark

**What:** each partition has a **replication factor** (usually 3): one **leader** and N−1 **followers** on other brokers. All produce and (by default) consume traffic goes to the leader. Followers continuously fetch from the leader, exactly like consumers, and append to their own copy.

**Why:** if the leader's broker dies, a follower that has all the data takes over, and nothing acknowledged is lost.

**The ISR (in-sync replica set).** The leader tracks which followers are caught up. A follower that hasn't caught up within `replica.lag.time.max.ms` (30 seconds by default) is removed from the ISR; when it catches up, it's added back. Only ISR members are eligible to become leader (unless you enable unclean election, which you shouldn't).

**The high watermark.** The leader knows how far each in-sync follower has copied. The high watermark is the offset up to which *all* ISR members have the data. Consumers can only read below the high watermark. Why: if a consumer read a record that only the leader had, and the leader then died, the new leader wouldn't have that record. The consumer would have seen data that no longer exists.

```
                      offsets:   0  1  2  3  4  5  6  7
Leader (broker 2)  log end = 8   ■  ■  ■  ■  ■  ■  ■  ■
Follower (broker 1) log end = 6  ■  ■  ■  ■  ■  ■
Follower (broker 3) log end = 7  ■  ■  ■  ■  ■  ■  ■
                                                  ▲
                      high watermark = 6: offsets 0–5 are on every ISR member → visible to consumers
```

**How `acks` and `min.insync.replicas` fit in.** With `acks=all`, the leader waits until every current ISR member has the record before acknowledging the producer. `min.insync.replicas=2` adds a floor: if the ISR has shrunk to fewer than 2 members, the leader rejects writes with `NotEnoughReplicas` rather than acknowledging a write that exists on only one machine.

```seq
title: Leader failover (RF 3, acks=all, min.insync.replicas=2)
participants: Producer, Leader B2, Follower B1, Follower B3, Controller
Producer -> Leader B2: produce (acks=all)
Follower B1 -> Leader B2: fetch
Follower B3 -> Leader B2: fetch
Leader B2 --> Producer: ack (all ISR have it)
note Leader B2: broker 2 crashes
Controller -> Controller: B2 missed heartbeats
Controller -> Follower B1: you are leader (new epoch)
Controller --> Follower B3: follow B1
Producer -> Follower B1: retry produce after metadata refresh
```

**Leader epochs.** Every leadership change increments a leader epoch. When an old leader comes back, it uses the epoch to find exactly where its log diverged from the new leader's and truncates any records that were never fully replicated (and so were never acknowledged with `acks=all`). This prevents divergent histories.

> **Analogy** — The leader is the head chef reading out orders; followers are sous-chefs writing every order into their own notebooks. An order is only "confirmed to the customer" once every sous-chef who is keeping up has written it down. If the head chef collapses, a sous-chef with a complete notebook takes over, and no confirmed order is lost.

> **Say it** — "Each partition has a leader and followers that copy it. Followers that keep up form the ISR. With `acks=all` and `min.insync.replicas=2`, a write is only acknowledged once at least two replicas have it, and consumers only see records below the high watermark, the point every in-sync replica has reached. So when a leader dies, an in-sync follower takes over with every acknowledged record."

### 8. Controller and KRaft (cluster metadata)

**What:** the **controller** is the brain of the cluster. It tracks which brokers are alive, decides which replica leads each partition, records ISR changes, and handles topic creation and configuration. Brokers do the data work; the controller makes the decisions.

**Why it needs consensus:** if two nodes both thought they were the controller, they could elect two different leaders for the same partition (split brain). So controller state must be agreed by a quorum.

**How KRaft works.** Since Kafka 4.0, the metadata lives in Kafka itself, in an internal, replicated metadata log (`__cluster_metadata`) managed by a small **controller quorum** (usually 3 or 5 controller nodes) using the **Raft** consensus protocol. One controller is the active leader; the others are hot standbys with the full log, so failover takes moments. Brokers fetch the metadata log and keep a local, up-to-date copy, so they learn of changes as events rather than by polling.

**Why it replaced ZooKeeper:** one system to run and secure instead of two; much faster controller failover (no reloading all metadata from ZooKeeper); and support for millions of partitions per cluster.

> **Say it** — "The controller manages cluster metadata: broker liveness, partition leaders and ISR changes. Since Kafka 4.0 that metadata is a Raft-replicated log inside Kafka itself, called KRaft, so ZooKeeper is gone and controller failover is near-instant."

### 9. Producer

**What:** the client library that writes records. It isn't a thin "send" call: it has its own buffering, batching, compression, retries and partitioning.

**How it works inside:**

```flow
title: Inside the Java producer
dir: TB
app: Your code\nsend(record) [client]
ser: Serializer +\npartitioner
acc: Record accumulator\n(one batch per partition)
snd: Sender thread\n(compress, send)
br: Partition leaders [queue]
app -> ser
ser -> acc
acc -> snd : batch full or linger.ms
snd -> br : ProduceRequest
br --> snd : ack / error → retry
```

1. `send()` serialises the key and value and picks a partition: `murmur2(key) % numPartitions` for keyed records; the **sticky partitioner** for unkeyed ones.
2. The record is added to an in-memory batch for that partition in the **record accumulator** (bounded by `buffer.memory`, 32 MB by default; `send()` blocks up to `max.block.ms` if it's full).
3. A background **sender thread** sends a batch when it reaches `batch.size` (16 KB by default) or has waited `linger.ms`, compressing it first. Batches for the same broker are grouped into one request.
4. The leader replies according to `acks`. On retriable errors (leader moved, timeout), the producer retries until `delivery.timeout.ms` (2 minutes by default) runs out. Your callback or `Future` gets the final result.

**Why batching and linger matter:** sending one record per request would waste network round trips and compress badly. Waiting a few milliseconds to fill a batch gives much higher throughput and better compression for a small latency cost. This is the main throughput knob.

**Idempotence (on by default since Kafka 3.0):** the broker gives the producer an ID, and each batch carries a sequence number per partition, so a retried batch the broker already has is recognised and dropped. Retries can't create duplicates or reorder records (with up to 5 in-flight requests per connection).

```java
Properties p = new Properties();
p.put("bootstrap.servers", "b1:9092,b2:9092,b3:9092");
p.put("acks", "all");                    // wait for the ISR
p.put("enable.idempotence", "true");     // no duplicates or reordering on retry
p.put("linger.ms", "10");                // wait up to 10 ms to fill batches
p.put("batch.size", "65536");            // 64 KB batches
p.put("compression.type", "zstd");
producer.send(new ProducerRecord<>("orders", orderId, json), (meta, ex) -> {
    if (ex != null) log.error("send failed after retries", ex);   // decide: retry later, DLQ, alert
});
```

> **Trap** — `send()` is asynchronous. If the application exits (or a pod is killed) without `producer.flush()` or `close()`, records still in the accumulator are lost even though `send()` "returned".

> **Say it** — "The producer hashes the key to pick a partition, buffers records into per-partition batches, and a background thread compresses and sends them when a batch fills or `linger.ms` expires. With `acks=all` and idempotence on, retries can't lose, duplicate or reorder records."

### 10. Consumer

**What:** the client that reads records. It **pulls**: it repeatedly calls `poll()`, which fetches batches of records from the partition leaders it's assigned.

**Why pull and not push:** each consumer reads at its own pace, so a slow consumer builds up lag instead of being overwhelmed; the broker stays simple (no per-consumer delivery state); and consumers can batch reads efficiently and rewind whenever they like.

**How the poll loop works:**

```java
consumer.subscribe(List.of("orders"));
while (running) {
    ConsumerRecords<String, String> records = consumer.poll(Duration.ofMillis(500));
    for (var r : records) {
        process(r);                 // must be idempotent: may see a record again after a crash
    }
    consumer.commitSync();          // commit AFTER processing → at-least-once
}
```

- A fetch returns up to `max.poll.records` (500 by default). The broker can hold a fetch until `fetch.min.bytes` is available or `fetch.max.wait.ms` (500 ms) passes, which avoids busy polling.
- Liveness is checked two ways: a background **heartbeat** to the group coordinator (`session.timeout.ms`, 45 seconds by default) catches crashed processes; `max.poll.interval.ms` (5 minutes by default) catches a consumer that's alive but stuck or too slow between polls.
- `KafkaConsumer` isn't thread-safe. Use one consumer per thread, or one consumer handing records to a worker pool (and then be careful with commits).

> **Say it** — "Consumers pull. Each one runs a poll loop, processes the batch, and commits its offset afterwards. Pulling means a slow consumer just builds lag instead of being overwhelmed, and Kafka never has to track per-message delivery."

### 11. Consumer group and the group coordinator

**What:** consumers that share a `group.id` form a **group**, and together they read a topic once between them. Kafka assigns each partition to **exactly one** consumer in the group.

**Why:** this is how Kafka scales consumption (add consumers, up to the partition count) while keeping per-partition order (one partition is never processed by two group members at once). Different groups get their own copy of the stream: billing and analytics each see every record.

```
Topic "orders": 6 partitions

Group "billing", 3 consumers:   C1 ◄ P0,P1    C2 ◄ P2,P3    C3 ◄ P4,P5
Group "billing", 6 consumers:   one partition each
Group "billing", 8 consumers:   6 busy, 2 IDLE   ← parallelism is capped by partitions
Group "analytics", 1 consumer:  A1 ◄ P0…P5      (same data, its own offsets)
```

**How assignment works:** one broker is the group's **coordinator** (the leader of the `__consumer_offsets` partition that the group ID hashes to). Consumers join through it. When membership changes (a consumer joins, leaves, crashes, or is too slow), the coordinator triggers a **rebalance** and partitions are reassigned. With the classic protocol, one consumer acts as group leader and computes the assignment; with the new protocol (KIP-848, Kafka 4.0), the broker computes it and moves partitions incrementally.

> **Analogy** — A consumer group is a team splitting a pile of mailbags (partitions). Each bag goes to one team member, so letters in a bag stay in order. More team members means faster sorting, but only up to one person per bag; extra people just stand around. A different team (another group) gets its own full copy of every bag.

> **Say it** — "Consumers with the same group ID share the work: each partition goes to exactly one consumer in the group, so parallelism is capped by the partition count. Different groups are independent and each sees every record. Membership changes trigger a rebalance."

### 12. Committed offsets and `__consumer_offsets`

**What:** each group stores its position per partition ("billing has processed P1 up to offset 3") by writing to an internal, compacted topic, `__consumer_offsets`.

**Why it's stored in Kafka:** it's durable and replicated like any other data; compaction keeps only the latest offset per (group, topic, partition); and it scales with the cluster.

**Why commit timing decides your delivery guarantee:**

```
Commit AFTER processing:   read → process → commit     crash before commit → reprocess → AT-LEAST-ONCE (duplicates possible)
Commit BEFORE processing:  read → commit → process     crash before process → record skipped → AT-MOST-ONCE (loss possible)
Commit atomically with output (Kafka transactions, or offset stored in your DB in the same transaction) → EXACTLY-ONCE EFFECT
```

> **Say it** — "Each group commits its offset per partition to an internal compacted topic. Committing after processing gives at-least-once, so processing must be idempotent; committing atomically with the output, through Kafka transactions or by storing the offset in the same database transaction, gives exactly-once effect."

### How the blocks fit together: one record's life

```seq
title: One record, end to end
participants: Producer, Leader, Followers, Coordinator, Consumer
Producer -> Producer: key → P1, batch
Producer -> Leader: produce (acks=all)
Followers -> Leader: fetch
Leader --> Producer: ack (ISR has it)
note Leader: high watermark moves
Consumer -> Leader: fetch from offset
Leader --> Consumer: records < HW
Consumer -> Consumer: process
Consumer -> Coordinator: commit offset
```

## Writing a record
1. The producer serialises the key and value, and the partitioner picks a partition: `murmur2(key) % numPartitions`. Records with no key use the **sticky partitioner** (fill a batch for one partition, then switch), which gives bigger batches.
2. Records accumulate in a per-partition batch until `batch.size` fills or `linger.ms` passes, then the batch is compressed (lz4, zstd, snappy, gzip) and sent.
3. The leader appends to its log (in the OS page cache, not necessarily fsynced). Followers fetch and append.
4. With `acks=all`, the leader replies once all ISR members have the record. The **high watermark** advances; consumers only see records below it.

**Why "not necessarily fsynced" is safe.** Kafka relies on *replication* for durability, not on flushing each write to disk. A record acknowledged with `acks=all` is in the memory (page cache) of several brokers on different machines. Losing it would need all of them to crash before the OS flushes, which is far less likely than one disk failing, and much faster than fsyncing every write.

## Reading a record
1. The consumer asks the leader for records from its next offset (the committed offset after a restart).
2. The leader finds the segment by offset, uses the index to find the byte position, and sends the data straight from the page cache (zero-copy when possible), up to the high watermark.
3. The consumer deserialises and processes the batch, then commits the next offset to read.
4. If the consumer is caught up, the data is almost always still in the page cache, so reads never touch disk. A consumer replaying old data reads sequentially from disk (or from tiered storage), which is still efficient.

## Why Kafka is so fast
- **Sequential disk I/O:** appends and sequential reads are fast even on spinning disks.
- **The OS page cache** serves recent data from memory, so consumers that keep up never touch disk.
- **Zero-copy (`sendfile`):** bytes go from the page cache to the network socket without entering user space (when TLS isn't used).
- **Batching and compression** end to end: the broker stores the producer's compressed batch as is.
- **Dumb broker, smart client:** the broker doesn't track per-message state; consumers track their own offset.

> **Analogy** — Kafka is fast for the same reason a conveyor belt beats a waiter. A waiter (a traditional queue) walks each plate to a specific table and waits for a thank-you. A conveyor belt just keeps moving full trays in one direction, and each diner takes what they want and remembers which tray they're up to.

## In production

A ride-hailing platform publishes `location-updates` keyed by `driverId` at 200,000 events per second across 120 partitions. Three consumer groups read it: the matching service (real-time), a fraud detector, and a Kafka Connect sink writing to S3 for analytics. When the matching service deploys a buggy version, they fix it and **reset the group's offsets** to 10 minutes ago to reprocess. Nothing upstream changes.

**Reading that example through the building blocks:** the key `driverId` keeps each driver's updates in order (partition); 120 partitions allow up to 120 matching consumers (consumer group); three groups read the same data independently (offsets per group); the replay works because the data was retained, not deleted on read (segments and retention); and the reset uses the time index to find the offset from 10 minutes ago.

> **From your work** — In the Scope 3 ingestion pipeline, files arriving over SFTP or HTTP were parsed into rows, and a batching producer grouped them per key (flushing at 500 rows or on a timer), compressed them (JSON → GZIP → Base64), and merged failed batches back for retry. The consumer used manual acknowledgement, deduplicated by offset ID, isolated failures per emission category, and used a semaphore for back-pressure. Because jobs ran 1–2 hours, you set `max.poll.records=1`, concurrency 1 and `max.poll.interval.ms` to 2 hours so long jobs didn't trigger rebalances. This ran on **Azure Event Hubs' Kafka endpoint**.

**Mapping your pipeline to the building blocks (so you can explain it in an interview):** your batching producer is the application-level version of the record accumulator (batch per key, flush on size or time, compress). The consumer **acknowledged a message once it held a processing slot, before the 1–2 hour job ran**: that's deliberately at-most-once per delivery. If a pod crashed mid-job, Kafka wouldn't redeliver; instead the upload stayed incomplete and a reconciliation cron and a retrigger endpoint reprocessed it by reference id. You chose this over "commit after processing" because redelivering hour-long jobs risked duplicate rows in the accounting tables. Offset-ID deduplication guards against duplicates within a pod; because that map is in memory, a durable processed-message table is the natural next step to mention. The semaphore is back-pressure: when processing slots were full the consumer stopped polling, so the backlog stayed in Kafka as lag rather than in memory. And the 2-hour `max.poll.interval.ms` exists because of how the consumer liveness check works.

## Say it

> **30 seconds** — Kafka is a distributed, replicated, append-only log. Topics are split into partitions spread across brokers; producers append, and consumers read at their own pace by tracking offsets. Data stays for a retention period, so many consumer groups can read the same stream independently and replay it. You get ordering per partition, horizontal scale through partitions, and durability through replication.

> **2 minutes** — Each partition has a leader broker and followers; with replication factor 3, `acks=all` and `min.insync.replicas=2`, a write is acknowledged only when at least two replicas have it, so losing one broker loses nothing. Producers pick a partition by hashing the key, so all events for, say, one order stay in order. Consumers form groups; each partition goes to one consumer in the group, so parallelism is capped by the partition count, and when consumers join or leave there's a rebalance. Consumers commit offsets after processing, which gives at-least-once delivery, so processing must be idempotent. Kafka is fast because it's sequential I/O through the page cache with batching, compression and zero-copy. The operational things you watch are consumer lag, under-replicated partitions, rebalance frequency and disk usage.

### The whiteboard version (5 minutes, building block by building block)

Use this when the interviewer says "explain Kafka to me" and gives you a marker. Draw as you talk.

1. **"It's a log."** Draw one long box with numbered cells. "Kafka stores events in an append-only log. New events go at the end, each gets an offset, and nothing is deleted when it's read, only by retention."
2. **"Split into partitions for scale."** Draw three logs. "One log on one machine has limits, so a topic is split into partitions. That gives parallel writes and reads. Order is guaranteed only within a partition, so the producer hashes a key, like the order ID, to keep related events together."
3. **"Spread and copied across brokers."** Draw three servers, with leader and follower copies. "Partitions live on brokers. Each has a leader and followers; followers that keep up are the ISR. With `acks=all` and `min.insync.replicas=2`, a write is confirmed only when two copies exist, so a broker failure loses nothing."
4. **"Consumers read in groups."** Draw two groups. "Consumers in a group split the partitions, one consumer per partition, so you scale up to the partition count. Another group reads the same data independently."
5. **"Offsets are the bookmark."** Mark a committed offset. "Each group commits how far it got. Commit after processing gives at-least-once, so consumers must be idempotent. Moving the offset back is replay."
6. **Close with trade-offs:** "No ordering across partitions, partition count caps parallelism, no per-message retries or delays built in, and it's more to operate than a managed queue. That's why I'd pick SQS for simple work queues."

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

**Why replication factor 3 with `min.insync.replicas=2`, and not 2 and 2?** With RF 3 and min ISR 2, you can lose one broker (or take one down for maintenance) and still accept writes safely. With RF 2 and min ISR 2, any single broker restart blocks writes to its partitions; with RF 2 and min ISR 1, a single failure leaves you writing to only one copy. Three and two is the standard balance of durability and availability.

### Idempotent producer and transactions
- **Idempotent producer:** each producer gets a producer ID; each batch carries a per-partition sequence number. The broker rejects duplicates and out-of-order sequences, so retries can't duplicate or reorder (with up to 5 in-flight requests).
- **Transactions:** a `transactional.id` lets a producer write to several partitions **and commit consumer offsets** atomically. Consumers with `isolation.level=read_committed` skip aborted records. This is how Kafka Streams achieves exactly-once for consume → transform → produce.
- **Boundary:** this exactly-once ends at Kafka. Writing to a database is outside the transaction.

**How a transaction works inside.** The producer registers its `transactional.id` with a **transaction coordinator** (a broker), which fences off any older producer instance with the same ID (so a zombie from before a restart can't write). The producer writes records to several partitions, sends its consumer offsets to the transaction, then commits. The coordinator writes **commit markers** into every partition involved. `read_committed` consumers only deliver records once they see the commit marker and skip aborted ones.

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

```bash
# Replay the billing group from 10:00 UTC (stop the group's consumers first)
kafka-consumer-groups --bootstrap-server b1:9092 --group billing --topic orders \
  --reset-offsets --to-datetime 2026-12-09T10:00:00.000 --execute
```

### Partitions: how many?
- Throughput: if one consumer handles 5 MB/s and you need 100 MB/s, you need at least 20 partitions, plus headroom for growth (for example 2×).
- **You can add partitions but never remove them**, and adding them remaps keys (breaking per-key order across the change). Over-provision moderately at creation.
- Too many partitions cost: more open files, slower leader elections, more memory in clients, longer rebalances. Thousands per broker is fine on modern Kafka; hundreds of thousands per cluster needs care.
- **Hot partitions:** a skewed key (one huge customer) overloads one partition. Fixes: salt the key (`customerId#N`) when per-key ordering isn't needed, or give heavy tenants their own topic.

**A sizing walk-through to say aloud.** "Peak is 30 MB/s of writes. One partition comfortably handles about 10 MB/s on the broker side, but my consumers process about 2 MB/s each because they write to a database, so consumption is the bottleneck: 30 ÷ 2 = 15 partitions to keep up, doubled for growth and catch-up headroom, so 30 or so. With RF 3 that's 90 replicas, spread over 3–6 brokers: trivial for Kafka."

### Consumer lag
Lag = log end offset − committed offset, per partition. Watch both **lag** and **lag in time** (how old is the oldest unprocessed record). Growing lag means consumers are slower than producers; a sudden lag on one partition means a hot key or a stuck message.

**Why lag in time is the better alert.** "50,000 messages behind" means nothing without the rate: at 100,000 messages per second it's half a second; at 10 per second it's over an hour. "The oldest unprocessed record is 4 minutes old" maps directly to a freshness SLO. Tools such as Burrow, Kafka exporter metrics or MSK's `EstimatedMaxTimeLag` give it.

### Retention and compaction
- **Delete policy:** keep data for `retention.ms` (for example 7 days) or `retention.bytes`.
- **Compact policy:** keep at least the **latest value per key**; older values are cleaned up. A `null` value is a **tombstone** that deletes the key. Used for changelogs and state, such as the latest customer profile.
- **Tiered storage** (KIP-405, production ready in Kafka 3.9): old segments move to object storage like S3, so brokers keep only the hot tail on local disk. Long retention becomes cheap.

```
Compacted topic "customer-profile" (before and after cleaning)
before:  c1:v1  c2:v1  c1:v2  c3:v1  c2:v2  c1:v3  c3:null
after:                               c2:v2  c1:v3  c3:null (tombstone, removed later)
```

### The ecosystem
- **Kafka Connect:** source and sink connectors (Debezium for CDC, S3 sink, JDBC). Includes a DLQ for sink connectors.
- **Schema Registry:** Avro, Protobuf or JSON Schema with compatibility rules (backward, forward, full) so producers can't break consumers.
- **Kafka Streams / Flink:** stateful stream processing: joins, windows, aggregations.
- **Managed:** Amazon MSK (and MSK Serverless), Confluent Cloud, Azure Event Hubs (Kafka protocol), Redpanda (Kafka API, C++, no JVM).
- **Share groups** (KIP-932, "queues for Kafka", early access in 4.0): queue-style consumption where several consumers share one partition with per-message acknowledgement. Worth naming to show you're current; don't build on it yet.

### Event Hubs vs real Kafka (your environment)
Event Hubs speaks the Kafka protocol but isn't Kafka. Partition counts are fixed at creation on some tiers, consumer-group counts are capped by tier, Kafka transactions and compaction support depend on tier and have historically been limited, and you don't tune brokers. Know this in case they probe.

### What to monitor

| Metric | Why it matters |
|---|---|
| Consumer lag (records and time) per group | Consumers falling behind; freshness SLOs |
| Under-replicated partitions | Followers falling out of the ISR: durability is reduced right now |
| Offline partitions / no leader | Partitions unavailable for reads and writes |
| ISR shrink and expand rate | Flapping brokers, network or disk trouble |
| Request latency (produce, fetch) p99 | Broker overload, slow disks |
| Rebalance rate per group | Consumers timing out, bad deploy settings |
| Disk usage per broker | Retention misconfigured or a runaway producer |
| Producer error and retry rate | `NotEnoughReplicas`, timeouts, throttling |

## Compare
See the *RabbitMQ, Redis Streams and the big comparison* module for the full Kafka vs SQS vs RabbitMQ matrix. The short version:

| Need | Pick |
|---|---|
| Replay, many independent consumers, per-key order, very high throughput | Kafka |
| Simple work queue, zero operations, scales automatically | SQS |
| Complex routing, per-message acks, priorities, request/reply | RabbitMQ |
| AWS-native streaming with less operational work than Kafka | Kinesis Data Streams |

## Building-block interview questions

<details class="q"><summary>Why does Kafka need partitions at all? Why not one big log per topic?</summary>

One log lives on one broker, so it's limited by that machine's disk and network, and within a consumer group only one consumer could read it while keeping order. Partitions spread a topic across brokers (scale), let many consumers in a group read in parallel (one per partition), and still give strict ordering where it matters, within a partition, chosen by key. The cost is no global order across the topic.

**Follow-up: so how would you get global ordering if you really needed it?** One partition, which means one consumer per group and one broker's throughput. It's rarely truly needed; usually ordering per entity is enough.

</details>

<details class="q"><summary>What exactly is the ISR, and what happens when a follower falls out of it?</summary>

The in-sync replica set is the leader plus the followers that have caught up within `replica.lag.time.max.ms`. Only ISR members count for `acks=all` and only they can be elected leader. When a slow follower drops out, the leader stops waiting for it, so writes continue at full speed, and the partition shows as under-replicated. If the ISR shrinks below `min.insync.replicas`, producers using `acks=all` get `NotEnoughReplicas` errors rather than weakly durable writes. When the follower catches up, it rejoins.

**Follow-up: why not just wait for all replicas, in sync or not?** One slow or dead follower would then block every write to the partition. The ISR lets Kafka keep strong durability (every live, caught-up replica has the data) without being held hostage by a lagging one.

</details>

<details class="q"><summary>What is the high watermark and why can't consumers read past it?</summary>

It's the highest offset that every ISR member has copied. Records above it exist only on some replicas, so if the leader failed, the new leader might not have them. If consumers could read those records, they might act on data that then disappears. Reading only below the high watermark guarantees consumers see only records that survive a leader failover.

**Follow-up: does that add latency?** A little: a record becomes visible once followers have fetched it, typically milliseconds within one region. It's the same wait `acks=all` already imposes on the producer.

</details>

<details class="q"><summary>What happens, step by step, when the broker leading a partition dies?</summary>

The controller notices the broker has stopped heartbeating, picks a new leader from that partition's ISR, bumps the leader epoch and publishes the change in the metadata log. Brokers and clients learn the new leader; producers and consumers get "not leader" errors, refresh metadata and retry against the new leader. Because the new leader was in the ISR, it has every record acknowledged with `acks=all`. When the old broker returns, it truncates any unreplicated records using the leader epoch and rejoins as a follower.

**Follow-up: what if every ISR member is gone?** The partition goes offline (no leader) rather than electing an out-of-date replica, as long as unclean leader election is disabled. You trade availability for no data loss; enabling unclean election restores availability but silently loses records.

</details>

<details class="q"><summary>How does a consumer group decide which consumer reads which partition?</summary>

Every member joins through the group coordinator, a broker chosen by hashing the group ID. The coordinator runs a rebalance: with the classic protocol, a member acting as group leader computes the assignment using the configured assignor (range, round-robin, sticky, or cooperative sticky) and the coordinator distributes it; with the KIP-848 protocol in Kafka 4.0, the broker computes the assignment and moves partitions incrementally. Each partition always ends up with exactly one consumer in the group.

**Follow-up: what triggers a rebalance?** A consumer joining or leaving, a consumer missing heartbeats (`session.timeout.ms`), a consumer not polling within `max.poll.interval.ms`, or a change to the subscribed topics' partitions.

</details>

<details class="q"><summary>Where are consumer offsets stored, and what happens if a consumer crashes mid-batch?</summary>

In the internal compacted topic `__consumer_offsets`, keyed by group, topic and partition. If a consumer crashes after processing some records but before committing, another consumer takes over its partitions after the rebalance and starts from the last committed offset, so the uncommitted records are processed again. That's at-least-once delivery, which is why processing must be idempotent.

**Follow-up: how do you make it exactly-once into a database?** Store the processed event IDs (or the offsets themselves) in the same database transaction as the business change, and skip duplicates. See the payment scenario below.

</details>

<details class="q"><summary>Why can a Kafka broker serve data so fast without fsyncing every write?</summary>

Durability comes from replication across machines rather than from forcing each write to disk: an acknowledged record is in several brokers' page caches. Writes are sequential appends, reads of recent data come straight from the page cache, the broker sends bytes to the socket with zero-copy, and the producer's compressed batches are stored and served as is. The broker also does no per-message bookkeeping, because consumers track their own offsets.

</details>

<details class="q"><summary>What's the difference between a topic's retention and compaction, and when would you use each?</summary>

Delete retention removes whole segments older than `retention.ms` (or beyond `retention.bytes`): use it for event streams where history matters for a while, such as orders or clicks. Compaction keeps at least the latest record per key forever and removes older ones: use it for "current state" streams, such as the latest profile per customer, or changelog topics backing Kafka Streams state. You can combine them (`compact,delete`) to keep the latest per key but only for a limited time.

</details>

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

<details class="q"><summary>A broker's disk filled up overnight. What happened and what do you do?</summary>

Likely causes: a producer suddenly sending far more (a bug or a replay), retention set too long for the volume, a compacted topic that isn't compacting (a stuck cleaner thread), or partitions unevenly spread so one broker holds the hot ones. Immediate actions: find the biggest partitions on that broker, temporarily lower retention on the offending topic if the data is safe to drop, throttle the runaway producer with quotas, and add disk or move partitions to other brokers with the reassignment tool. Prevent it with disk-usage alerts at 70–80%, producer quotas, sensible per-topic retention, and tiered storage for long retention.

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
- **Not flushing the producer on shutdown:** records still in the accumulator are lost.
- **Confusing the two consumer timeouts:** `session.timeout.ms` catches dead processes via heartbeats; `max.poll.interval.ms` catches live but slow processing.
- **Saying "the leader writes to disk, then replicates":** durability comes from replication to the ISR, not from fsync.
- **Sharing one `KafkaConsumer` across threads:** it isn't thread-safe.
