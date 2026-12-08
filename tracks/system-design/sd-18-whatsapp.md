# Design WhatsApp (a chat system)
<!-- day: 9 | short: WhatsApp -->

A chat system tests real-time delivery, ordering, delivery guarantees, offline users, group fan-out and scale of connections. **Patterns:** real-time updates, high writes, fan-out (groups), dedupe, multi-region.

## 1. Requirements

**Functional**
- One-to-one and group chats (groups up to ~1,000 members).
- Delivery and read receipts (one tick sent, two ticks delivered, blue ticks read).
- Online presence and "last seen"; typing indicators.
- Offline users get messages when they reconnect, plus a push notification.
- Media (images, video, documents) sharing.
- Message history synced across a user's devices.

**Non-functional**
- Low latency: **< 200 ms** delivery when both users are online in the same region.
- **No message loss** once the server acknowledges; no duplicates shown to the user.
- **Ordering** within a conversation.
- Huge scale: hundreds of millions of concurrent connections.
- End-to-end encryption (the server stores ciphertext).

## 2. Estimates
- 500M DAU × 40 messages/day = **20B messages/day** → ~230k/s average, ~700k/s peak.
- 200 B per message (ciphertext + metadata) → **4 TB/day**, ~1.5 PB/year (if stored server-side; WhatsApp historically deletes after delivery; many designs keep history).
- 150M concurrent connections at peak ÷ ~500k per gateway → **~300 gateway servers** (plus headroom).
- Media: if 10% of messages carry 200 KB on average → 400 TB/day of media, all in object storage + CDN.

## 3. API (over the WebSocket, plus a few HTTP calls)
```
→ send     {client_msg_id, conversation_id, ciphertext, type}
← ack      {client_msg_id, server_msg_id, seq}          one tick
← message  {conversation_id, server_msg_id, seq, sender, ciphertext}
→ receipt  {conversation_id, up_to_seq, type: delivered|read}
→ sync     {conversation_id, after_seq}                  on reconnect
HTTP: POST /media/upload-url -> presigned URL;  GET /conversations?cursor=
```

## 4. Data model
```
messages        PK (conversation_id, bucket)  CK seq DESC   -> sender_id, server_msg_id, ciphertext, type, created_at
conversations   conversation_id -> type, member list (for groups), last_seq
user_inbox      PK user_id  CK (updated_at, conversation_id) -> last_seq, unread_count   (conversation list)
receipts        (conversation_id, user_id) -> delivered_seq, read_seq
devices         user_id -> [device_id, push_token, last_seen]
```
- Messages in a **wide-column store** (Cassandra/ScyllaDB; Discord famously moved trillions of messages to ScyllaDB): partition by conversation (+ time bucket to bound partition size), cluster by `seq`. "Latest 50 messages" is one partition slice.
- **Per-conversation sequence numbers** give ordering and make sync trivial ("give me everything after seq 1042").

## 5. High-level design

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

- **Gateways** hold WebSocket connections and nothing else (stateless apart from connections). They authenticate the connection, register `user/device → gateway` in the session registry, forward client frames to the message service, and push server frames to devices.
- **Message service** validates membership, assigns the next per-conversation `seq` (atomic counter per conversation), persists the message, acknowledges the sender, and publishes delivery work.
- **Routing**: for each recipient device, look up its gateway in the registry and publish to that gateway's channel; if no session, queue a push notification.
- **Presence**: heartbeats from gateways update `last_seen` in Redis with a TTL; subscribers (only contacts with the chat open) get presence changes.

## 6. Request flows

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

## 7. Deep dives

### Deep dive 1: no loss, no duplicates, correct order
- **Durability before acknowledgement:** the sender's one tick means the message is persisted (quorum write). The client keeps unacknowledged messages in a local outbox and retries.
- **Idempotent sends:** the client generates `client_msg_id`; the message service dedupes on `(sender_device, client_msg_id)` (a short-lived dedupe table or a conditional insert), so a retry after a lost ack doesn't create a second message.
- **Ordering:** the per-conversation `seq` defines the order everyone sees. Clients render by `seq`, not arrival time, and detect gaps ("I have 1040 and 1042, fetch 1041").
- **Delivery is pull-backed push:** pushes over the socket are best effort; the truth is the store, and devices sync from their last `seq` on reconnect. This makes gateway crashes harmless.

### Deep dive 2: the sequence counter
A per-conversation counter must be atomic. Options: route all writes for a conversation through one partition owner (the message service instance that owns that conversation by consistent hashing) and increment in memory with periodic persistence; or use a store with atomic increments (Redis `INCR` per conversation, or a conditional update on the conversation row). One-to-one conversations have low write rates, so contention is negligible; large active groups are the only hot spots.

### Deep dive 3: group messages and fan-out
- Store the message **once** in the group's conversation partition; fan out only **delivery** (pointers/notifications) to members' devices.
- For a 1,000-member group, the message service publishes one delivery event; a fan-out worker looks up members, groups them by gateway, and sends one batch per gateway (not 1,000 individual publishes).
- Receipts in big groups are aggregated (show "read by 37" rather than streaming every receipt to every member).
- With end-to-end encryption, the sender encrypts per recipient device (or uses a group sender key shared via pairwise sessions), so group size also costs client CPU; that's one reason group sizes are capped.

### Deep dive 4: connections at scale
- An L4 load balancer with least-connections; gateways tuned for hundreds of thousands of connections each.
- Heartbeats every ~30 s; the registry entry has a TTL refreshed by heartbeats, so a crashed gateway's entries expire.
- On a gateway crash, clients reconnect (backoff + jitter) to another gateway and sync from their last `seq`.
- Deploys drain gateways slowly.

### Deep dive 5: presence and typing
- Presence is high-churn and low-value: keep it in Redis with TTLs, publish changes only to users who currently have that contact's chat open (subscription on open), and throttle updates.
- Typing indicators are ephemeral: forward through gateways without persistence; drop them under load.

### Deep dive 6: multi-device and multi-region
- Each device has its own registry entry and sync cursor; messages are delivered to all of a user's devices; history sync for a new device fetches from the store (or, with E2E, from another device).
- Multi-region: users connect to the nearest region's gateways; each conversation has a **home region** where its sequence is assigned; cross-region delivery goes over replicated queues. Messages replicate asynchronously to other regions for reads and disaster recovery.

### Deep dive 7: media
Clients upload encrypted media directly to object storage with a presigned URL and send a message containing the media key and decryption key; recipients download via the CDN. Thumbnails travel inline (small). Media expire after a retention period if undelivered.

## 8. Bottlenecks, failures and scaling
- **Message store:** partition by conversation + time bucket; quorum writes; TTL for retention.
- **Hot groups** (very large, very active): cap size, rate-limit sends, aggregate receipts, dedicated partitions.
- **Push provider limits:** batch and rate-limit; collapse multiple messages into one notification.
- **Monitoring:** end-to-end delivery latency (send → delivered receipt), ack latency, sync volumes after incidents, gateway connection counts, registry miss rate, push failure rate.

## Say it

> **30 seconds** — Clients keep a WebSocket to a gateway tier. The message service assigns a per-conversation sequence number, persists the message to a Cassandra-style store partitioned by conversation, acks the sender, and routes delivery through a session registry to the recipient's gateway, or sends a push if they're offline. Clients sync from their last sequence on reconnect, so pushes can be best effort and nothing is lost.

> **2 minutes** — Twenty billion messages a day is about 700,000 writes a second at peak, so messages go to a wide-column store partitioned by conversation and time bucket, ordered by a per-conversation sequence. Gateways only hold connections and register which gateway each device is on. A send carries a client message ID for idempotency; the message service dedupes it, assigns the sequence, does a quorum write, and acks: that's one tick. It then publishes delivery to the recipient's gateway via the registry and a bus; the delivered receipt becomes two ticks. Offline devices get a content-free push and sync everything after their last sequence when they reconnect, which also covers gateway crashes. Groups store each message once and fan out delivery in batches per gateway, with aggregated receipts. Presence and typing are ephemeral, kept in Redis with TTLs and only published to people looking. Media goes straight to object storage with presigned URLs and out through a CDN. For multiple regions, each conversation has a home region for sequencing and data replicates asynchronously.

## Follow-up questions

<details class="q"><summary>The sender loses connection right after sending. The server stored the message but the ack never arrived. What happens?</summary>

The client still has the message in its local outbox and retries on reconnect with the same `client_msg_id`. The server finds the existing message (dedupe on sender device + client ID) and returns the original ack with the same `server_msg_id` and `seq`. The user sees one message with one tick. Without the client ID, a duplicate would be created.
</details>

<details class="q"><summary>How do you keep "last seen" from generating huge write load?</summary>

Don't write it on every heartbeat to durable storage. Keep it in Redis with a TTL, updated at most every N seconds; persist to the database only on disconnect or periodically in batches. Only push presence changes to users who have the conversation open, and coarsen updates ("online", "last seen today at 14:02").
</details>

<details class="q"><summary>Why not use Kafka with one partition per conversation for ordering?</summary>

Hundreds of millions of conversations can't map to partitions one-to-one (Kafka partitions are heavyweight). You'd hash conversations onto partitions, which gives per-conversation ordering but couples unrelated conversations (head-of-line blocking) and makes per-conversation reads hard. Kafka is useful as a routing/delivery bus, but the conversation's order should come from the sequence number assigned at write time and the store ordered by it.
</details>

## Traps

- Treating socket delivery as guaranteed delivery.
- Ordering by timestamps from different devices.
- Writing a group message once per member in storage.
- Persisting presence and typing events.
- Forgetting multi-device sync.
