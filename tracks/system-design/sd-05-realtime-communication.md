# Real-time: polling, SSE, WebSockets, webhooks and WebRTC
<!-- day: 5 | short: Real-time -->

Normal HTTP is a conversation where only the client may speak first: it asks, the server answers. But chat, live comments, ride tracking, notifications, collaborative editing and dashboards all need the server to say something **without being asked**. This module walks through the ways to do that, from the simplest to the most powerful, and then how to run the powerful one for millions of users. It comes up as a deep dive in almost every chat, feed or ride-sharing design.

## The story: live comments on Shelfie

Shelfie adds comments. Users want to see new comments appear while they're looking at a post, like a live chat. Let's build it the way most teams do, one step at a time.

### Step 1. Short polling: "anything new?" every few seconds

The app asks `GET /posts/42/comments?since=1017` every 5 seconds.

> **Bad** — **Short polling.** It works and it's trivial to build, but it's wasteful: 1 million open apps polling every 5 seconds is 200,000 requests a second, and almost all of them answer "nothing new". Comments also arrive up to 5 seconds late.

### Step 2. Long polling: "tell me when there's something"

The app asks the same question, but the server **holds the request open** until there's a new comment (or a 30-second timeout), then answers. The app immediately asks again.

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

> **Good** — **Long polling.** Almost no empty answers and low delay, and it works everywhere plain HTTP works. But each waiting client holds a server connection (so you need asynchronous servers), and every message costs a fresh request with headers and auth.

### Step 3. Server-Sent Events: one request, an endless answer

The app makes one normal `GET`, and the server replies with `Content-Type: text/event-stream` and **never finishes the response**. Whenever there's a new comment, it writes another `data: ...` line down the same open response.

- The browser's built-in `EventSource` reconnects automatically and sends `Last-Event-ID`, so the server can resume where it left off.
- It's plain HTTP, so it works through most proxies and load balancers, and over HTTP/2 many streams share one connection.
- It's **one-way**: the server talks, the client listens. To post a comment, the client uses a normal `POST`.

> **Great** — **SSE for one-way streams.** For live comments, notifications, progress bars and dashboards, the client rarely needs to send anything, so SSE gives real push with almost no extra machinery.

> **In the wild** — When you watch a chatbot type its answer word by word, that's usually SSE. LLM APIs commonly stream tokens as server-sent events, because the traffic is one-way and plain HTTP is easy to put behind existing load balancers.

### Step 4. WebSockets: a two-way phone line

Now Shelfie adds direct messages with typing indicators. Both sides send often, and latency matters. The client sends a special HTTP request with `Upgrade: websocket`; the server answers `101 Switching Protocols`, and the same TCP connection becomes a **two-way channel** with only a few bytes of framing per message.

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

> **Great** — **WebSockets when both sides talk often**: chat, multiplayer games, collaborative editing, trading screens.

The catch: a WebSocket connection is **stateful**. It lives on one particular server for as long as it's open, possibly hours. Everything you learned about stateless servers no longer applies to that tier, which is why scaling it gets its own section below.

> **Analogy** — Short polling is calling a shop every five minutes to ask "is my order ready?". Long polling is calling and staying on hold until it is. SSE is the shop texting you updates. A WebSocket is an open phone line where both of you can talk at any moment, but the shop has to keep one line open for every customer.

## The other two: webhooks and WebRTC

### Webhooks: server to server
When the *receiver* is another company's server, not a browser, you use webhooks: your server sends an HTTP `POST` to a URL the customer registered, for each event ("payment succeeded", "repo pushed").

Webhooks are only useful if they're reliable:
- **Sign** every payload (HMAC with a shared secret, plus a timestamp to stop replays), so receivers know it's really you.
- **Retry** with exponential backoff for hours or days; receivers go down.
- Expect receivers to be **idempotent** (include an event ID), because retries mean duplicates.
- Give customers a dashboard to see and replay failed deliveries.
- Send them **from a queue**, never inline with the user's request.

> **In the wild** — Stripe's webhooks are the reference design most teams copy: each delivery carries a signature header that includes a timestamp, receivers are told to verify it and reject old timestamps, and failed deliveries are retried with backoff over several days.

### WebRTC: browser to browser
For audio and video calls, sending media through your servers adds latency and cost. WebRTC lets browsers exchange media **directly** over UDP, encrypted.
- A **signalling server** (often over WebSockets) passes connection offers between the two browsers.
- **STUN** helps each browser discover its public address; **TURN** relays the traffic when a direct connection is impossible (strict firewalls).
- For group calls, an **SFU** (selective forwarding unit) receives each person's stream once and forwards it to the others, instead of everyone sending to everyone.

## Choosing: the summary table

| Technique | Direction | Connection | Delay | Best for |
|---|---|---|---|---|
| **Short polling** | Client asks every N seconds | New request each time | Up to N seconds | Rare updates, simplicity, dashboards refreshing every minute |
| **Long polling** | Client asks; server holds until there's data | Request held open, then re-issued | Low | Fallback when WebSockets are blocked; moderate update rates |
| **Server-Sent Events (SSE)** | Server → client only | One long-lived HTTP response | Low | Notifications, live feeds, progress, LLM token streaming |
| **WebSockets** | Both ways | One long-lived TCP connection upgraded from HTTP | Lowest | Chat, games, collaborative editing, trading |
| **Webhooks** | Server → **another server** | HTTP POST per event | Low | Integrations: payment succeeded, repo pushed |
| **WebRTC** | Peer to peer (browser ↔ browser) | UDP with NAT traversal | Very low | Audio and video calls, screen sharing |

> **Rule of thumb** — Pick the simplest that fits: polling if updates are rare, SSE if only the server talks, WebSockets only when both sides talk often.

> **From your work** — The agent chat in the AI platform streamed responses over SSE. That's the right choice for one-way token streaming: plain HTTP, automatic reconnection, works through proxies. Use it to explain why you'd pick SSE over WebSockets when the client doesn't need to push.

## Running WebSockets for millions of users

### The situation
Shelfie's DMs take off: 5 million people are connected at once. Each connection is pinned to one server. A message from Alice (connected to server 3) must reach Bob (connected to server 41). Deploys restart servers that hold hundreds of thousands of live connections. This is a classic senior deep dive.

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

The nine things to say, in order:

1. **A dedicated gateway tier** holds connections and does nothing else. Business logic stays in stateless services, so you can deploy logic without dropping connections.
2. **Load balancing:** an L4 (TCP) load balancer, or L7 with WebSocket support. Use **least connections**, because connections are long-lived and round robin leaves new servers nearly empty after a deploy.
3. **Finding the right connection** (Alice on server 3 → Bob on server 41):
   - **Registry:** keep `user_id → gateway_id` in Redis; the sender's service publishes to that gateway's channel.
   - **Pub/sub fan-out:** every gateway subscribes to topics (per user, per room). Simpler, but each gateway receives every message for its subscriptions.
4. **Capacity:** a tuned server can hold hundreds of thousands of mostly idle connections (each costs file descriptors, kernel buffers and roughly 10–50 KB of memory). Chatty connections reduce that a lot.
5. **Heartbeats:** ping/pong every 20–60 seconds, to detect dead connections and stop NAT devices and load balancers closing idle ones.
6. **Reconnecting:** clients reconnect with exponential backoff **plus random jitter**, and resume from the last sequence number they saw, so nothing is lost. Without jitter, one gateway restart makes all its clients reconnect at the same instant: a thundering herd.
7. **Deploys:** drain gently: stop accepting new connections, ask clients to reconnect elsewhere, close slowly over minutes.
8. **Delivery guarantees:** the socket is not durable. **Persist the message first, push second**; on reconnect, clients ask "give me everything since sequence N".
9. **Back-pressure:** if a client reads slowly, cap its send buffer and drop or merge updates (for a moving car, only the latest position matters).

> **In the wild** — Discord has written publicly about its real-time gateway, built on Elixir and the Erlang VM, which holds millions of concurrent WebSocket connections and fans messages out to everyone in a server. The shape matches the diagram above: a connection tier that only handles sockets, separate from the services that own the data.

> **Remember this** — Polling → long polling → SSE → WebSockets is a ladder of more push for more complexity. Webhooks are for servers, WebRTC for media. WebSockets are stateful: separate gateway tier, registry, least connections, heartbeats, jittered reconnects, persist before push.

## Say it

> **30 seconds** — For server-to-client updates I choose between polling, long polling, SSE and WebSockets. SSE is the simplest real push for one-way streams like notifications or LLM tokens; WebSockets when both sides send frequently, like chat or collaborative editing; webhooks for server-to-server events; and WebRTC for audio and video. WebSockets are stateful, so at scale I run a dedicated gateway tier with a registry of which gateway holds each user.

> **2 minutes** — Short polling is simple but wasteful; long polling holds the request open until there's data. SSE streams events over a normal HTTP response, reconnects automatically with a last event ID, and works well over HTTP/2, but it's one-way. WebSockets upgrade an HTTP connection to a full-duplex channel with tiny framing overhead, which suits chat and games. The catch is that connections are stateful and long-lived, so I put them on a dedicated gateway tier behind an L4 load balancer with least connections, store a user-to-gateway mapping in Redis, and route messages through pub/sub. I add heartbeats to detect dead connections, reconnect with backoff and jitter, and treat the socket as non-durable: persist first, push second, and let clients resync from a sequence number. For webhooks I sign payloads, retry with backoff from a queue and expect receivers to be idempotent.

## Practice

<details class="q"><summary>You need live order-status updates on a food delivery app. Which technique?</summary>

Updates are infrequent and one-way (server → client), so SSE or even long polling is enough; push notifications cover the app when it's in the background. WebSockets would work but add gateway complexity for little gain. If the same screen also streams the courier's location every few seconds, SSE still fits (one-way). Persist status changes so a reconnecting client can fetch the current state.
</details>

<details class="q"><summary>After a gateway deploy, 2 million clients reconnect at once and the auth service falls over. Fix it.</summary>

This is a thundering herd. Clients must reconnect with exponential backoff and random jitter. Deploys should drain gateways gradually (rolling, a few percent at a time, closing connections over minutes). Make reconnecting cheap: validate a signed token locally at the gateway instead of calling the auth service per connection, and rate-limit reconnect attempts at the load balancer. Pre-scale capacity before planned deploys.
</details>

<details class="q"><summary>How do you send a message to a user whose WebSocket is on a different server from the sender's?</summary>

Look up the recipient's gateway in a registry (`user_id → gateway_id` in Redis, set on connect with a TTL refreshed by heartbeats) and publish to that gateway's channel, or have gateways subscribe to per-user channels on a pub/sub bus (Redis pub/sub, Kafka, NATS). If the user is offline (no registry entry), store the message and send a push notification. Users with several devices have several entries.
</details>

<details class="q"><summary>Why is a WebSocket push not enough to guarantee a chat message is delivered?</summary>

The connection can drop at any moment: the phone goes into a tunnel, the gateway restarts, the app is killed. A message written to a dead socket is simply lost, and the sender may already have been told "sent". So the message is written to durable storage first (with a per-conversation sequence number), then pushed as a best-effort shortcut. The client acknowledges what it received, and on reconnect asks for everything after its last sequence number, so gaps are filled.
</details>

<details class="q"><summary>You're designing a stock-price dashboard updated several times a second. A teammate proposes WebSockets. Agree?</summary>

Probably SSE. The traffic is one-way (prices to the browser), SSE is plain HTTP so it fits existing load balancers, CDNs and auth, and it reconnects automatically. WebSockets would be justified if users also send frequent messages on the same screen (placing orders with very low latency). Either way, coalesce updates per symbol so a slow client gets the latest price rather than a backlog.
</details>

## Traps

- Treating a WebSocket push as delivery. Persist first; push is best effort.
- Round-robin load balancing for long-lived connections.
- No jitter on reconnects.
- Using WebSockets where SSE or polling would do.
- Sending webhooks synchronously, with no signing or retries.
