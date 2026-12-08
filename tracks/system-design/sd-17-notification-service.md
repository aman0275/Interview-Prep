# Design a notification service
<!-- day: 9 | short: Notifications -->

A notification service sends push notifications, emails, SMS and in-app messages on behalf of many internal teams. It's a favourite because it combines fan-out, scheduling, third-party unreliability, deduplication, rate limiting and user preferences. **Patterns:** fan-out, spikes, dedupe, scheduling, surviving failures.

## 1. Requirements

**Functional**
- Internal services send notifications to a user (or a segment) through one API: `push`, `email`, `sms`, `in_app`.
- Templates with localisation; user preferences (opt-outs per channel and category, quiet hours, time zone).
- Scheduled sends ("tomorrow at 9 am local time") and campaigns to millions.
- Delivery status tracking (sent, delivered, opened, failed).

**Non-functional**
- Transactional notifications (OTP, password reset, payment receipt) must arrive in **seconds**, even during a marketing blast.
- At-least-once delivery to providers, but **no duplicate notifications to users**.
- Survive provider outages (APNs, FCM, SES, Twilio) without losing messages.
- Respect provider rate limits and per-user frequency caps.

## 2. Estimates
- 50M DAU, ~10 notifications per user per day → 500M/day → ~6,000/s average.
- Campaign spikes: 20M users in 10 minutes → **~33,000/s**.
- Each notification record ~1 KB → 500 GB/day of logs; keep 30–90 days hot.

## 3. API
```
POST /v1/notifications
{
  "idempotency_key": "order-123-shipped",
  "user_id": "u42",                 // or "segment_id"
  "category": "order_updates",      // drives preferences and priority
  "priority": "high",               // high = transactional, low = marketing
  "template": "order_shipped", "params": {"order": "123"},
  "channels": ["push", "email"],    // or let preferences decide
  "send_at": "2026-12-10T09:00:00", "timezone": "user"
}
-> 202 {notification_id}
```

## 4. Data model
```
user_preferences: user_id | channel | category | opted_in | quiet_hours | timezone
devices:          user_id | device_token | platform | last_seen        (many per user)
templates:        template_id | locale | channel | subject | body | version
notifications:    notification_id | user_id | category | status | created_at | idempotency_key (unique)
deliveries:       notification_id | channel | provider | status | attempts | provider_msg_id | updated_at
```

## 5. High-level design

```flow
title: Notification service architecture
svc: Internal services [client]
api: Notification API\nvalidate, dedupe
sch: Scheduler\n(due-time index) [worker]
seg: Segment expander\n(campaigns) [worker]
hq: High-priority queue [queue]
lq: Low-priority queue [queue]
pr: Preference + render\nworkers [worker]
cq: Per-channel queues\npush / email / sms [queue]
snd: Channel senders\nrate-limited [worker]
prov: Providers\nAPNs, FCM, SES, Twilio [ext]
db: Notification store\n+ preferences [db]
svc -> api : POST /notifications
api -> db : record (idempotency key)
api --> hq : transactional
api --> sch : later
api --> seg : campaign
sch --> lq
seg --> lq
hq --> pr
lq --> pr
pr --> cq : per channel
cq --> snd
snd -> prov
prov --> snd : status callbacks
```

**Responsibilities**
1. **API**: authenticates the calling service, validates, enforces the idempotency key (unique constraint), writes a record, enqueues by priority, returns `202`.
2. **Scheduler**: holds future sends; when due, enqueues them.
3. **Segment expander**: turns "all users in segment X" into per-user jobs in batches (paged reads of the segment), at a controlled rate.
4. **Preference and render workers**: load preferences (cached), drop opted-out channels, apply quiet hours (reschedule) and frequency caps, render the template in the user's locale, choose devices and addresses.
5. **Channel queues and senders**: one queue per channel (and per provider), so a slow SMS provider never blocks push; senders respect provider rate limits, retry with backoff, and record results.
6. **Status callbacks**: providers report delivery, bounces, invalid tokens; update deliveries and clean up dead device tokens.

## 6. Request flow

```seq
title: A transactional push notification
participants: Order svc, API, Renderer, Sender, APNs/FCM
Order svc -> API: POST, idempotency_key = order-123-shipped
API -> API: insert; duplicate key returns existing id
API --> Order svc: 202 {notification_id}
API -> Renderer: via high-priority queue
Renderer -> Renderer: prefs, quiet hours, render
Renderer -> Sender: one job per device (push queue)
Sender -> APNs/FCM: send (token bucket per provider)
APNs/FCM --> Sender: accepted / invalid token
Sender -> Sender: record status, drop dead tokens
```

## 7. Deep dives

### Deep dive 1: priority isolation
Marketing blasts must never delay OTPs. Use **separate queues and worker pools per priority** (and per channel), with reserved capacity for high priority. The campaign expander feeds the low-priority queue at a throttled rate. Autoscale workers on queue depth (KEDA), with a cap on low-priority workers so they can't saturate providers.

### Deep dive 2: no duplicate notifications
Duplicates come from service retries, queue redelivery (at-least-once), and sender retries after timeouts.
- **API level:** unique idempotency key per logical notification.
- **Worker level:** a delivery record keyed by `(notification_id, channel, device)` with a state machine (`PENDING → SENDING → SENT`); a worker claims it with a conditional update, so a redelivered message sees `SENT` and skips.
- **Provider level:** pass a provider idempotency key where supported (some email and SMS APIs accept one); for push, a short dedupe window keyed by `notification_id` on the device side (collapse IDs) prevents visible duplicates.
- Accept that true exactly-once to a phone is impossible; make the rare duplicate harmless (collapse keys, idempotent in-app inbox).

### Deep dive 3: third-party failures and rate limits
- Each provider has rate limits; senders use a **token bucket per provider account** (shared via Redis) and back off on `429`.
- **Retries** with exponential backoff and jitter, a maximum age (an OTP older than 5 minutes is useless: drop it), then a DLQ with alerting.
- **Circuit breaker** per provider; **failover** to a secondary provider for critical channels (a second SMS vendor).
- **Invalid tokens** from APNs/FCM are deleted so you stop paying to send to dead devices.

### Deep dive 4: scheduling and time zones
- Store `send_at` in UTC after resolving the user's time zone. A scheduler table indexed by `(due_bucket, send_at)` is polled by workers using `SELECT … FOR UPDATE SKIP LOCKED` in small batches; or use per-minute buckets in Redis sorted sets.
- Campaigns "at 9 am local time" become 24+ time-zone waves, which also spreads load.
- **Quiet hours**: if rendering happens during a user's quiet hours, reschedule to the end of the window (except critical categories).

### Deep dive 5: frequency caps and user experience
- Per-user caps per category ("max 3 marketing pushes a day") using Redis counters with TTL.
- **Batching/digests**: collapse many similar events ("5 people liked your post") within a window.
- Respect unsubscribes immediately (preferences cached with short TTL and invalidated on change); legal requirements (unsubscribe links, consent) for email and SMS.

## 8. Bottlenecks, failures and scaling
- **Campaign spikes:** the expander rate-limits itself; queues buffer; providers are the real ceiling, so plan sends over a window.
- **Preference lookups:** cache in Redis; preload in batches during campaign expansion.
- **Storage:** notification history partitioned by day, TTL after 90 days; aggregates in an analytics store.
- **Monitoring:** queue age per priority (the key SLO: OTP queue age < 5 s), send success rate per provider, provider latency, DLQ size, invalid-token rate, unsubscribe rate.

> **From your work** — The anomaly-detection system's daily cron sent consolidated email alerts (one digest instead of one email per anomaly), and the duplicate-detection job emailed alerts too. Those are small-scale versions of digesting and batching. The per-queue concurrency limiter on SQS in carbon-ledger is the same idea as per-channel sender pools.

## Say it

> **30 seconds** — Services call one API with an idempotency key; we record the notification, then route it through priority queues so transactional messages never wait behind campaigns. Workers apply preferences, quiet hours and frequency caps, render templates, and put jobs on per-channel queues, where rate-limited senders call APNs, FCM, email and SMS providers with retries, circuit breakers and fallback providers. Delivery state machines prevent duplicates.

> **2 minutes** — The API authenticates the caller, enforces a unique idempotency key, stores the request and returns 202. Immediate transactional notifications go to a high-priority queue; future ones to a scheduler; campaigns to a segment expander that pages through users at a throttled rate into a low-priority queue. Render workers load cached preferences, drop opted-out channels, reschedule for quiet hours, apply frequency caps and render localised templates, then fan out per device or address into per-channel queues. Senders are isolated per channel and provider, use shared token buckets for provider rate limits, retry with backoff and jitter but drop stale OTPs, trip circuit breakers and fail over to a second provider, and record results. A delivery record per notification, channel and device with conditional state transitions makes redelivery safe. Provider callbacks update status and delete dead tokens. The key metric is queue age for the high-priority path.

## Follow-up questions

<details class="q"><summary>The SMS provider is down for 30 minutes. What happens to OTPs?</summary>

The circuit breaker opens; critical SMS fails over to the secondary provider. If both are down, OTP jobs older than their usefulness (e.g., 5 minutes) are dropped rather than sent late, and the user can request another code (or the app offers email/push as an alternative). Non-critical SMS waits in the queue and drains at the provider's rate limit after recovery. Alert on provider error rate and queue age.
</details>

<details class="q"><summary>How do you send a campaign to 20 million users without overwhelming anything?</summary>

The expander reads the segment in pages (cursor over a precomputed segment table or export file), enqueues in batches with a rate limit, ideally spread across time zones. Low-priority workers have a capped concurrency; senders respect provider limits; preference lookups are batched. Track progress per campaign (sent count, failures) and allow pausing. Total time is bounded by provider throughput, so communicate that to the marketing team.
</details>

<details class="q"><summary>A user received the same push notification three times. Where would you look?</summary>

Was the idempotency key missing or different across retries from the calling service? Did workers process redelivered queue messages without checking the delivery record (visibility timeout shorter than processing time)? Did the sender retry after a timeout though the provider had accepted it? Does the user have three registered device tokens for one device (stale tokens not cleaned)? Fix each layer: keys, conditional state transitions, visibility timeouts longer than p99 processing, collapse IDs, and token hygiene.
</details>

## Traps

- One shared queue for OTPs and marketing.
- Retrying forever (late OTPs and reminders are worse than none).
- Calling providers synchronously from the API.
- Ignoring preferences and legal opt-outs.
