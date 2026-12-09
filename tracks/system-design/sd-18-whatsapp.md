# Design WhatsApp (a chat system)
<!-- day: 12 | short: WhatsApp -->

Chat is the purest real-time design question. Underneath the friendly ticks are hard problems: delivering in under a fifth of a second, never losing a message, never showing one twice, keeping everyone's order identical, handling phones that go offline in tunnels, and holding hundreds of millions of open connections. Day 5's WebSocket section was preparation for this.

**Patterns:** real-time updates · high writes · fan-out (groups) · deduplication · multi-region.

## The product in one minute

You send "on my way" to a friend. One grey tick: the server has it. Two grey ticks: it reached their phone. Two blue ticks: they read it. If their phone is off, they get a notification later and the message is waiting. If you lose signal while sending, the message sends when you reconnect, exactly once. Groups of up to about a thousand people see every message in the same order.

> **In the wild** — WhatsApp is famous for how few engineers ran it: by widely reported accounts, around fifty engineers supported hundreds of millions of users, on servers built with Erlang, a language designed for telephone switches that holds huge numbers of lightweight connections per machine. The lesson for interviews: the right connection layer and a simple, durable message path matter more than a large architecture.

## Phase 1. Understand

### Features
- One-to-one and group chats (groups up to ~1,000 members).
- Delivery and read receipts (one tick sent, two ticks delivered, blue ticks read).
- Online presence and "last seen"; typing indicators.
- Offline users get messages when they reconnect, plus a push notification.
- Sharing media (images, video, documents).
- Message history synced across a user's devices.

### Qualities
- **Fast:** under 200 ms delivery when both users are online in the same region.
- **No loss** once the server acknowledges; **no duplicates** shown to users.
- **Ordering** within a conversation.
- **Huge scale:** hundreds of millions of concurrent connections.
- **End-to-end encryption:** the server stores ciphertext it can't read.

### Numbers
- 500M DAU × 40 messages a day = **20B messages a day** → ~230k a second on average, **~700k at peak**.
- 200 B per message (ciphertext + metadata) → **4 TB a day**, ~1.5 PB a year if history is stored server-side.
- 150M concurrent connections at peak ÷ ~500k per gateway → **~300 gateway servers** plus headroom.
- Media: if 10% of messages carry 200 KB on average → 400 TB a day, all in object storage + CDN.

**Conclusion:** "Write-heavy, connection-heavy and ordering-sensitive. The two hardest parts are the delivery guarantee and the connection tier."

## Phase 2. Shape: entities and API

```text
messages        PK (conversation_id, bucket)  CK seq DESC   -> sender_id, server_msg_id, ciphertext, type, created_at
conversations   conversation_id -> type, member list (for groups), last_seq
user_inbox      PK user_id  CK (updated_at, conversation_id) -> last_seq, unread_count   (conversation list)
receipts        (conversation_id, user_id) -> delivered_seq, read_seq
devices         user_id -> [device_id, push_token, last_seen]
```

- Messages go in a **wide-column store** (Cassandra/ScyllaDB), partitioned by conversation (+ a time bucket so partitions don't grow forever) and clustered by `seq`. "Latest 50 messages" is one partition slice.
- **Per-conversation sequence numbers** give a single agreed order and make syncing trivial: "give me everything after seq 1042".

The API is mostly frames over the WebSocket, plus a few HTTP calls:

```text
→ send     {client_msg_id, conversation_id, ciphertext, type}
← ack      {client_msg_id, server_msg_id, seq}          one tick
← message  {conversation_id, server_msg_id, seq, sender, ciphertext}
→ receipt  {conversation_id, up_to_seq, type: delivered|read}
→ sync     {conversation_id, after_seq}                  on reconnect
HTTP: POST /media/upload-url -> presigned URL;  GET /conversations?cursor=
```

## Phase 3. Design: grow it

**Version 1:** phones poll `GET /messages?since=…` every few seconds. Simple, but slow (seconds of delay) and wasteful (millions of empty polls).

**Version 2:** phones keep a **WebSocket** open. Messages are pushed instantly. But connections are stateful: Alice is on server 3 and Bob on server 41, so the system must know where Bob is.

**Version 3:** a dedicated **gateway tier** that only holds connections, a **session registry** (`device → gateway`), a **message service** that orders and stores, and a **push notifier** for offline phones:

```flow
title: Chat system architecture
a: Phone A [client]
b: Phone B [client]
lb: L4 load balancer [lb]
gw1: Gateway A\n(WebSockets)
gw2: Gateway B\n(WebSockets)
reg: Session registry\nuser -> gateway [cache]
ms: Message service\nassign seq, persist
db: Message store\n(Cassandra) [db]
bus: Routing bus\n(Kafka / pub-sub) [queue]
pn: Push notifier [worker]
apns: APNs / FCM [ext]
pres: Presence service [cache]
media: Object storage + CDN [store]
a -> lb
lb -> gw1
gw2 -> b : push frame
gw1 -> ms : send
ms -> db : append
ms --> bus : deliver to recipients
bus --> gw2 : if online
bus --> pn : if offline
pn -> apns
gw1 -> reg
gw2 -> reg
gw1 -> pres : heartbeats
a -> media : upload via presigned URL
```

- **Gateways** hold WebSockets and nothing else. They authenticate the connection, register `device → gateway`, forward frames to the message service, and push frames to devices.
- **Message service** checks membership, assigns the next per-conversation `seq`, persists, acknowledges the sender, and publishes delivery work.
- **Routing:** for each recipient device, look up its gateway and publish to that gateway's channel; no session means queue a push notification.
- **Presence:** gateway heartbeats update `last_seen` in Redis with a TTL; changes go only to contacts who have the chat open.

```seq
title: Sending a message to an online user
participants: Phone A, Gateway A, Msg service, Gateway B, Phone B
Phone A -> Gateway A: send(client_msg_id, ciphertext)
Gateway A -> Msg service: forward
Msg service -> Msg service: seq = next(conv); persist
Msg service --> Gateway A: ack(server_msg_id, seq)
Gateway A --> Phone A: one tick
Msg service -> Gateway B: route via registry + bus
Gateway B -> Phone B: message(seq)
Phone B --> Gateway B: delivered(up_to_seq)
Gateway B --> Msg service: store receipt
Msg service --> Phone A: two ticks (via Gateway A)
```

```seq
title: Recipient offline, then reconnects
participants: Msg service, Push notifier, Phone B, Gateway B
Msg service -> Push notifier: no session for B
Push notifier -> Phone B: push "New message" (no content)
Phone B -> Gateway B: connect + auth
Phone B -> Gateway B: sync(conv, after_seq = 1041)
Gateway B -> Msg service: fetch seq > 1041
Msg service --> Phone B: messages 1042..1050
Phone B --> Msg service: delivered(up_to_seq = 1050)
```

## Phase 4. Deepen

### Deep dive 1: no loss, no duplicates, correct order

> **Bad** — **Push over the socket and call it delivered.** A gateway restart or a phone entering a tunnel drops in-flight messages silently, and the sender already saw a tick.

> **Good** — **Acknowledge and retry.** The server acks only after persisting; the client keeps unacknowledged messages and resends. No loss, but a resend after a lost ack creates a **duplicate**, and messages from two devices can arrive in different orders for different people.

> **Great** — **Persist, sequence, and sync:**
> - **Durable before the tick:** the one tick means a quorum write succeeded. The client keeps unacked messages in a local outbox.
> - **Idempotent sends:** the client attaches a `client_msg_id`; the server dedupes on `(sender_device, client_msg_id)`, so a retry returns the original ack instead of a second message.
> - **One order:** the per-conversation `seq` is the order everyone sees. Clients sort by `seq`, not arrival time, and notice gaps ("I have 1040 and 1042; fetch 1041").
> - **Push is a shortcut, the store is the truth:** devices sync from their last `seq` on reconnect, which makes gateway crashes harmless.

> **Analogy** — Think of numbered pages in a shared notebook. Whoever holds the notebook (the message service) numbers each new page. If you were away, you just ask "what comes after page 1041?". Pushing pages to you as they're written is a courtesy; the notebook is what counts.

### Deep dive 2: the sequence counter
Each conversation's counter must increase atomically.
- Route all writes for a conversation through **one owner** (the message-service instance that owns it by consistent hashing) and increment in memory with periodic persistence; or
- use an atomic increment in a store (Redis `INCR` per conversation, or a conditional update on the conversation row).

One-to-one chats write slowly, so contention is negligible; only large, very active groups are hot.

### Deep dive 3: group messages and fan-out

> **Bad** — **Store a copy of the message for every member.** A message to a 1,000-member group becomes 1,000 writes and 1,000 copies.

> **Good** — **Store once, deliver to each member.** The message lives once in the group's partition; only delivery (a pointer or notification) fans out. But 1,000 separate publishes per message still adds up.

> **Great** — **Batch the delivery by gateway.** The message service publishes one delivery event; a fan-out worker looks up members, groups their devices by gateway, and sends **one batch per gateway**. Receipts are aggregated ("read by 37") instead of streaming every receipt to every member.

With end-to-end encryption, the sender encrypts per recipient device (or uses a group "sender key" shared through pairwise sessions), so group size also costs the sender's phone CPU, one reason groups are capped.

### Deep dive 4: hundreds of millions of connections
- An L4 load balancer with least connections; gateways tuned for hundreds of thousands of connections each.
- Heartbeats every ~30 s; the registry entry has a TTL refreshed by heartbeats, so a crashed gateway's entries simply expire.
- On a gateway crash, clients reconnect (backoff + jitter) to another gateway and sync from their last `seq`.
- Deploys drain gateways slowly.

### Deep dive 5: presence and typing
- Presence is high-churn and low-value: Redis with TTLs, published only to users who currently have that contact's chat open, and throttled.
- Typing indicators are ephemeral: forwarded through gateways, never stored, and dropped under load.

### Deep dive 6: multiple devices and regions
- Each device has its own registry entry and sync cursor; messages go to all of a user's devices. A new device fetches history from the store (or, with end-to-end encryption, from another of the user's devices).
- Users connect to the nearest region's gateways. Each conversation has a **home region** that assigns its sequence; cross-region delivery uses replicated queues, and messages replicate asynchronously for reads and disaster recovery.

### Deep dive 7: media
Clients upload encrypted media directly to object storage with a presigned URL, then send a normal message containing the media key and the decryption key; recipients download through the CDN. Small thumbnails travel inline. Undelivered media expires after a retention period.

## Wrap-up: bottlenecks, failures and monitoring
- **Message store:** partitioned by conversation + time bucket; quorum writes; TTL for retention.
- **Hot groups:** cap size, rate-limit sends, aggregate receipts, dedicated partitions.
- **Push provider limits:** batch and rate-limit; collapse several messages into one notification.
- **Monitor:** end-to-end delivery latency (send → delivered receipt), ack latency, sync volume after incidents, gateway connection counts, registry miss rate, push failure rate.

> **Remember this** — Gateways hold sockets; the message service sequences and persists. One tick = durable. `client_msg_id` = no duplicates. `seq` = one order. Push is best effort; sync from last `seq` is the guarantee. Groups: store once, deliver in batches per gateway.

## Say it

> **30 seconds** — Clients keep a WebSocket to a gateway tier. The message service assigns a per-conversation sequence number, persists the message to a Cassandra-style store partitioned by conversation, acks the sender, and routes delivery through a session registry to the recipient's gateway, or sends a push if they're offline. Clients sync from their last sequence on reconnect, so pushes can be best effort and nothing is lost.

> **2 minutes** — Twenty billion messages a day is about 700,000 writes a second at peak, so messages go to a wide-column store partitioned by conversation and time bucket, ordered by a per-conversation sequence. Gateways only hold connections and register which gateway each device is on. A send carries a client message ID for idempotency; the message service dedupes it, assigns the sequence, does a quorum write, and acks: that's one tick. It then publishes delivery to the recipient's gateway via the registry and a bus; the delivered receipt becomes two ticks. Offline devices get a content-free push and sync everything after their last sequence when they reconnect, which also covers gateway crashes. Groups store each message once and fan out delivery in batches per gateway, with aggregated receipts. Presence and typing are ephemeral, kept in Redis with TTLs and only published to people looking. Media goes straight to object storage with presigned URLs and out through a CDN. For multiple regions, each conversation has a home region for sequencing and data replicates asynchronously.

## Practice

<details class="q"><summary>The sender loses connection right after sending. The server stored the message but the ack never arrived. What happens?</summary>

The client still has the message in its local outbox and retries on reconnect with the same `client_msg_id`. The server finds the existing message (dedupe on sender device + client ID) and returns the original ack with the same `server_msg_id` and `seq`. The user sees one message with one tick. Without the client ID, a duplicate would be created.
</details>

<details class="q"><summary>How do you keep "last seen" from generating huge write load?</summary>

Don't write it to durable storage on every heartbeat. Keep it in Redis with a TTL, updated at most every N seconds; persist to the database only on disconnect or periodically in batches. Only push presence changes to users who have the conversation open, and coarsen updates ("online", "last seen today at 14:02").
</details>

<details class="q"><summary>Why not use Kafka with one partition per conversation for ordering?</summary>

Hundreds of millions of conversations can't map one-to-one onto Kafka partitions, which are heavyweight. You'd hash conversations onto partitions, which keeps per-conversation order but couples unrelated conversations (one slow consumer blocks others) and makes per-conversation reads hard. Kafka is useful as a routing and delivery bus, but the conversation's order should come from the sequence number assigned at write time and the store ordered by it.
</details>

<details class="q"><summary>A gateway holding 400,000 connections crashes. Walk through what happens.</summary>

Those clients see their sockets close and reconnect with exponential backoff and jitter, spreading 400k reconnects over tens of seconds; the load balancer sends them to other gateways. Each re-registers in the session registry (the crashed gateway's entries expire via TTL). Each client syncs from its last `seq` per conversation, fetching anything sent while it was disconnected. Messages sent to those users during the gap were persisted and either pushed via notification or simply picked up by sync. Nothing is lost; the cost is a spike of sync reads, which the store should be sized for.
</details>

<details class="q"><summary>How do read receipts work in a 500-member group without overwhelming everyone?</summary>

Each member's device reports "read up to seq N" for the conversation, stored per (conversation, user) as a single high-water mark, not per message. The sender isn't sent 500 individual receipt events; the app shows an aggregate ("read by 37") computed from the stored marks when the sender opens message info. Updates are throttled and batched, and very large groups may disable detailed receipts entirely.
</details>

## Traps

- Treating socket delivery as guaranteed delivery.
- Ordering by timestamps from different devices.
- Writing a group message once per member in storage.
- Persisting presence and typing events.
- Forgetting multi-device sync.
