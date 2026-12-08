# Real-time communication: polling, SSE, WebSockets, webhooks and WebRTC
<!-- day: 3 | short: Real-time -->

Chat, live comments, ride tracking, notifications, collaborative editing and dashboards all need the server to tell the client something **without the client asking first**. HTTP was built for request–response, so there's a family of techniques for pushing data. Choosing the right one, and scaling it, is a recurring deep dive.

## Understand

| Technique | Direction | Connection | Latency | Best for |
|---|---|---|---|---|
| **Short polling** | Client asks every N seconds | New request each time | Up to N seconds | Rare updates, simplicity, dashboards refreshing every minute |
| **Long polling** | Client asks; server holds the request until there's data (or a timeout) | Request held open, then re-issued | Low | Fallback when WebSockets are blocked; moderate update rates |
| **Server-Sent Events (SSE)** | Server → client only | One long-lived HTTP response streaming events | Low | Notifications, live feeds, progress, LLM token streaming |
| **WebSockets** | Both ways | One long-lived TCP connection upgraded from HTTP | Lowest | Chat, games, collaborative editing, trading |
| **Webhooks** | Server → **another server** | HTTP POST per event | Low | Integrations: payment succeeded, repo pushed |
| **WebRTC** | Peer to peer (browser ↔ browser) | UDP with NAT traversal | Very low | Audio and video calls, screen sharing |

## How it works

### Short and long polling

```seq
title: Long polling
participants: Client, Server
Client -> Server: GET /updates?since=42
note Server: hold the request until new data or 30 s timeout
Server --> Client: 200 [events 43-45]
Client -> Server: GET /updates?since=45 (immediately)
note Server: nothing new for 30 s
Server --> Client: 204 No Content
Client -> Server: GET /updates?since=45
```

- Short polling wastes requests: 1M clients polling every 5 s is 200k requests/s, mostly empty.
- Long polling cuts empty responses but still re-establishes a request after every message, and each waiting request holds a server connection (use async servers).

### Server-Sent Events
- A normal `GET` returns `Content-Type: text/event-stream` and never ends; the server writes `data: ...\n\n` lines.
- The browser's `EventSource` reconnects automatically and sends `Last-Event-ID`, so the server can resume.
- Works through most proxies and over HTTP/2 (many streams on one connection). One-way only: the client sends data with normal requests.

### WebSockets

```seq
title: WebSocket lifecycle
participants: Client, Gateway, Backend
Client -> Gateway: GET /ws  Upgrade: websocket
Gateway --> Client: 101 Switching Protocols
Client -> Gateway: auth frame (token)
Gateway -> Backend: register user_id -> gateway_id
Backend --> Gateway: message for this user
Gateway --> Client: push frame
Client -> Gateway: ping (every 30 s)
Gateway --> Client: pong
```

- Full duplex, low overhead per message (a few bytes of framing).
- **Stateful:** each connection lives on one server. This is what makes scaling harder than stateless HTTP.

### Webhooks
- Your server POSTs an event to a URL the customer registered.
- Reliability rules: **sign** each payload (HMAC with a shared secret, include a timestamp against replay), **retry** with exponential backoff for hours or days, make receivers **idempotent** (event IDs), and provide a dashboard to replay failed deliveries.
- Deliver from a queue, never inline with the user's request.

### WebRTC
- Browsers exchange media directly (UDP, SRTP encryption). A **signalling server** (often over WebSockets) exchanges connection offers; **STUN** discovers public addresses; **TURN** relays traffic when direct connection fails.
- For group calls, an **SFU** (selective forwarding unit) receives each participant's stream once and forwards it to others, instead of everyone sending to everyone.

## In production: scaling WebSockets to millions of connections

```flow
title: A WebSocket gateway tier
c: Clients [client]
lb: L4 load balancer [lb]
g1: Gateway 1
g2: Gateway 2
g3: Gateway N
reg: Connection registry\nuser -> gateway [cache]
bus: Pub/sub bus [queue]
app: App services
c -> lb : wss://
lb -> g1, g2, g3
g1 -> reg : register
g2 -> reg
g3 -> reg
app --> bus : event for user X
bus --> g1, g2, g3 : deliver
```

1. **A dedicated gateway tier** holds connections and does nothing else; business logic stays in stateless services. Gateways can be redeployed without redeploying logic.
2. **Load balancing:** an L4 (TCP) load balancer, or L7 with WebSocket support. Use least-connections, because connections are long-lived and round robin creates imbalance after deploys.
3. **Routing a message to the right connection:**
   - **Registry:** keep `user_id → gateway_id` in Redis; the sender's service publishes to that gateway's channel.
   - **Pub/sub fan-out:** every gateway subscribes to topics (per user, per room); simple, but every gateway receives every message for its subscriptions.
4. **Capacity:** a tuned server can hold hundreds of thousands of mostly idle connections (file descriptors, kernel buffers, memory per connection ~10–50 KB). Chatty connections reduce that a lot.
5. **Heartbeats:** ping/pong every 20–60 s to detect dead connections and keep NAT and load balancer idle timers from closing them.
6. **Reconnection:** clients reconnect with exponential backoff **plus jitter**, and resume from a last-seen sequence number so no messages are lost. Without jitter, a gateway restart causes a thundering herd of reconnects.
7. **Deploys:** drain gracefully: stop accepting new connections, tell clients to reconnect elsewhere, close slowly over minutes.
8. **Delivery guarantees:** the socket is not durable. Persist messages first, push second; clients fetch anything missed on reconnect ("sync since sequence N").
9. **Back-pressure:** if a client reads slowly, bound the per-connection send buffer and drop or coalesce updates (for example, only the latest location).

> **From your work** — The agent chat in the AI platform streamed responses over SSE. That's the right choice for one-way token streaming: plain HTTP, automatic reconnection, works through proxies. Use it to explain why you'd pick SSE over WebSockets when the client doesn't need to push.

## Say it

> **30 seconds** — For server-to-client updates I choose between polling, long polling, SSE and WebSockets. SSE is the simplest real push for one-way streams like notifications or LLM tokens; WebSockets when both sides send frequently, like chat or collaborative editing; webhooks for server-to-server events; and WebRTC for audio and video. WebSockets are stateful, so at scale I run a dedicated gateway tier with a registry of which gateway holds each user.

> **2 minutes** — Short polling is simple but wasteful; long polling holds the request open until there's data. SSE streams events over a normal HTTP response, reconnects automatically with a last event ID, and works well over HTTP/2, but it's one-way. WebSockets upgrade an HTTP connection to a full-duplex channel with tiny framing overhead, which suits chat and games. The catch is that connections are stateful and long-lived, so I put them on a dedicated gateway tier behind an L4 load balancer with least-connections, store a user-to-gateway mapping in Redis, and route messages through pub/sub. I add heartbeats to detect dead connections, reconnect with backoff and jitter, and treat the socket as non-durable: persist first, push second, and let clients resync from a sequence number. For webhooks I sign payloads, retry with backoff from a queue and expect receivers to be idempotent.

## Scenarios

<details class="q"><summary>You need live order-status updates on a food delivery app. Which technique?</summary>

Updates are infrequent and one-way (server → client), so SSE or even long polling is enough; push notifications cover the app in the background. WebSockets would work but add gateway complexity for little gain. If the same screen also streams the courier's location every few seconds, SSE still fits (one-way). Persist status changes so a reconnecting client can fetch current state.
</details>

<details class="q"><summary>After a gateway deploy, 2 million clients reconnect at once and the auth service falls over. Fix it.</summary>

This is a thundering herd. Clients must reconnect with exponential backoff and random jitter. Deploys should drain gateways gradually (rolling, a few percent at a time, close connections over minutes). Make reconnect cheap: validate a signed token locally at the gateway instead of calling the auth service for each connection, and rate-limit reconnect attempts at the load balancer. Pre-scale capacity before planned deploys.
</details>

<details class="q"><summary>How do you send a message to a user whose WebSocket is on a different server from the sender's?</summary>

Look up the recipient's gateway in a registry (`user_id → gateway_id` in Redis, set on connect with a TTL refreshed by heartbeats) and publish to that gateway's channel, or have gateways subscribe to per-user channels on a pub/sub bus (Redis pub/sub, Kafka, NATS). If the user is offline (no registry entry), store the message and send a push notification. Users with several devices have several entries.
</details>

## Traps

- Treating a WebSocket push as delivery. Persist first; push is best effort.
- Round-robin load balancing for long-lived connections.
- No jitter on reconnects.
- Using WebSockets where SSE or polling would do.
- Sending webhooks synchronously, with no signing or retries.
