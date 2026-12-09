# Design a notification service
<!-- day: 12 | short: Notifications -->

A notification service sends push notifications, emails, SMS and in-app messages on behalf of many internal teams. Interviewers like it because it packs a lot into one system: fan-out to millions, scheduling across time zones, unreliable third parties, deduplication, rate limits and user preferences. It's also a great place to show operational maturity.

**Patterns:** fan-out · traffic spikes · deduplication · scheduling · surviving failures.

## The story: the Black Friday password resets

At 9:00 on Black Friday, marketing sends "50% off everything" to 20 million users. At 9:02, thousands of people trying to log in request password-reset codes. The codes arrive 40 minutes later, behind 20 million marketing messages in the same queue. Customers can't log in to buy anything. The campaign that was meant to drive sales blocked them.

Every important decision in this design exists to stop that story happening: **priority isolation**, provider limits, deduplication, and treating a late one-time code as worse than none.

> **In the wild** — Slack once published the flowchart its notification system follows to decide whether to notify you at all (are you active on another device? is the channel muted? is it within your quiet hours?), and LinkedIn has written about a central system that limits how many notifications each member gets. Both show that **deciding not to send** is as important as sending.

## Phase 1. Understand

### Features
- Internal services send notifications to a user (or a segment) through one API: `push`, `email`, `sms`, `in_app`.
- Templates with localisation; user preferences (opt-outs per channel and category, quiet hours, time zone).
- Scheduled sends ("tomorrow at 9 am local time") and campaigns to millions.
- Delivery status tracking (sent, delivered, opened, failed).

### Qualities
- **Transactional** notifications (one-time codes, password resets, payment receipts) arrive in **seconds**, even during a marketing blast.
- At-least-once delivery to providers, but **no duplicate notifications** reaching users.
- Survive provider outages (APNs, FCM, SES, Twilio) without losing messages.
- Respect provider rate limits and per-user frequency caps.

### Numbers
- 50M DAU × ~10 notifications a day → 500M a day → **~6,000 a second** on average.
- Campaign spikes: 20M users in 10 minutes → **~33,000 a second**.
- ~1 KB per notification record → 500 GB a day of history; keep 30–90 days hot.

**Conclusion:** "Spikes are 5–10× the average and come from campaigns, so the design must isolate transactional traffic and pace bulk traffic to what providers accept."

## Phase 2. Shape: entities and API

```text
user_preferences: user_id | channel | category | opted_in | quiet_hours | timezone
devices:          user_id | device_token | platform | last_seen        (many per user)
templates:        template_id | locale | channel | subject | body | version
notifications:    notification_id | user_id | category | status | created_at | idempotency_key (unique)
deliveries:       notification_id | channel | provider | status | attempts | provider_msg_id | updated_at
```

```http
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

## Phase 3. Design: grow it

**Version 1:** the API calls APNs or the email provider directly and returns. It's simple, but the caller waits on a third party, provider outages become our outages, and there's no way to pace a campaign.

**Version 2:** the API records the request and puts it on a queue; workers send. Now callers get an instant `202`, and outages just make the queue longer. But one queue means the Black Friday story.

**Version 3:** separate paths by **priority** and **channel**, and add a scheduler and a campaign expander:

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

What each part does:
1. **API:** authenticates the calling service, validates, enforces the idempotency key (unique constraint), records the request, enqueues by priority, returns `202`.
2. **Scheduler:** holds future sends and enqueues them when due.
3. **Segment expander:** turns "everyone in segment X" into per-user jobs, paging through the segment at a controlled rate.
4. **Preference and render workers:** load preferences (cached), drop opted-out channels, apply quiet hours (reschedule) and frequency caps, render the template in the user's language, choose devices and addresses.
5. **Channel queues and senders:** one queue per channel (and per provider), so a slow SMS provider never blocks push; senders respect provider rate limits, retry with backoff, and record results.
6. **Status callbacks:** providers report deliveries, bounces and invalid tokens; update delivery records and delete dead device tokens.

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

## Phase 4. Deepen

### Deep dive 1: one-time codes must never wait behind campaigns

> **Bad** — **One queue for everything.** A 20M-user campaign sits in front of every password reset.

> **Good** — **A separate high-priority queue** with its own workers. Better, but if campaign workers and transactional workers share provider rate limits, campaigns can still use up the provider's capacity.

> **Great** — **Isolate end to end:** separate queues and worker pools per priority *and* per channel, **reserved provider capacity** for high priority (separate token buckets, or separate provider accounts), a throttled campaign expander, and autoscaling on queue depth (KEDA) with a cap on low-priority workers. The SLO you watch is **age of the oldest message** in the high-priority queue (say, under 5 seconds).

### Deep dive 2: no duplicate notifications
Duplicates come from three places: the calling service retrying, the queue redelivering (at-least-once), and the sender retrying after a timeout when the provider actually succeeded.

> **Bad** — **Trust the queue.** At-least-once delivery means some messages arrive twice, so some users get two pushes.

> **Good** — **An idempotency key at the API** (a unique constraint per logical notification), so caller retries don't create duplicates.

> **Great** — **Dedupe at every layer.** A delivery record keyed by `(notification_id, channel, device)` with a state machine (`PENDING → SENDING → SENT`); a worker claims it with a conditional update, so a redelivered message sees `SENT` and skips. Pass an idempotency key to providers that accept one; for push, use collapse IDs so the device shows one notification even if two arrive. And say honestly that exactly-once to a phone is impossible, so the rare duplicate must be harmless.

### Deep dive 3: third-party failures and rate limits
- Each provider has rate limits: senders use a **token bucket per provider account** (shared via Redis) and back off on `429`.
- **Retry** with exponential backoff and jitter, but with a **maximum age**: a one-time code older than 5 minutes is useless, so drop it. After that, a DLQ with alerting.
- **Circuit breaker** per provider, and **failover** to a secondary provider for critical channels (a second SMS vendor).
- **Invalid tokens** reported by APNs/FCM are deleted, so you stop paying to send to dead devices.

### Deep dive 4: scheduling and time zones
- Resolve the user's time zone and store `send_at` in UTC. A scheduler table indexed by `(due_bucket, send_at)` is polled by workers with `SELECT … FOR UPDATE SKIP LOCKED` in small batches, or use per-minute buckets in Redis sorted sets.
- "9 am local time" becomes 24+ waves as the day moves round the world, which conveniently spreads the load.
- **Quiet hours:** if rendering happens during a user's quiet hours, reschedule to the end of the window (except critical categories).

### Deep dive 5: don't annoy people
- Per-user caps per category ("at most 3 marketing pushes a day") with Redis counters and TTLs.
- **Digests:** collapse similar events in a window ("5 people liked your post") instead of five pushes.
- Respect unsubscribes immediately (preferences cached with a short TTL and invalidated on change), and the legal rules (unsubscribe links, consent) for email and SMS.

> **From your work** — The anomaly-detection system's daily cron sent consolidated email alerts (one digest instead of one email per anomaly), and the duplicate-detection job emailed alerts too. Those are small-scale versions of digesting and batching. The per-queue concurrency limiter on SQS in carbon-ledger is the same idea as per-channel sender pools.

## Wrap-up: bottlenecks, failures and monitoring
- **Campaign spikes:** the expander paces itself, queues buffer, and providers are the true ceiling, so campaigns are sent over a window, not an instant.
- **Preference lookups:** cache in Redis; preload in batches during campaign expansion.
- **Storage:** history partitioned by day, deleted after 90 days; aggregates in an analytics store.
- **Monitor:** oldest-message age per priority (OTP queue under 5 s), send success rate and latency per provider, DLQ size, invalid-token rate, unsubscribe rate.

> **Remember this** — Priority isolation end to end. Dedupe at the API, the worker and the provider. Retries with a maximum age. Per-provider token buckets, breakers and a backup provider. Time zones become waves. Watch queue age, not just queue length.

## Say it

> **30 seconds** — Services call one API with an idempotency key; we record the notification, then route it through priority queues so transactional messages never wait behind campaigns. Workers apply preferences, quiet hours and frequency caps, render templates, and put jobs on per-channel queues, where rate-limited senders call APNs, FCM, email and SMS providers with retries, circuit breakers and fallback providers. Delivery state machines prevent duplicates.

> **2 minutes** — The API authenticates the caller, enforces a unique idempotency key, stores the request and returns 202. Immediate transactional notifications go to a high-priority queue; future ones to a scheduler; campaigns to a segment expander that pages through users at a throttled rate into a low-priority queue. Render workers load cached preferences, drop opted-out channels, reschedule for quiet hours, apply frequency caps and render localised templates, then fan out per device or address into per-channel queues. Senders are isolated per channel and provider, use shared token buckets for provider rate limits, retry with backoff and jitter but drop stale one-time codes, trip circuit breakers and fail over to a second provider, and record results. A delivery record per notification, channel and device with conditional state transitions makes redelivery safe. Provider callbacks update status and delete dead tokens. The key metric is queue age for the high-priority path.

## Practice

<details class="q"><summary>The SMS provider is down for 30 minutes. What happens to one-time codes?</summary>

The circuit breaker opens; critical SMS fails over to the secondary provider. If both are down, codes older than their usefulness (say 5 minutes) are dropped rather than sent late, and the user can request another (or the app offers email or push instead). Non-critical SMS waits in the queue and drains at the provider's rate limit after recovery. Alert on provider error rate and queue age.
</details>

<details class="q"><summary>How do you send a campaign to 20 million users without overwhelming anything?</summary>

The expander reads the segment in pages (a cursor over a precomputed segment table or export file) and enqueues in batches with a rate limit, ideally spread across time zones. Low-priority workers have capped concurrency; senders respect provider limits; preference lookups are batched. Track progress per campaign (sent count, failures) and allow pausing. Total time is bounded by provider throughput, so tell the marketing team the realistic window.
</details>

<details class="q"><summary>A user received the same push notification three times. Where would you look?</summary>

Was the idempotency key missing or different across retries from the calling service? Did workers process redelivered queue messages without checking the delivery record (a visibility timeout shorter than processing time)? Did the sender retry after a timeout although the provider had accepted it? Does the user have three registered device tokens for one device (stale tokens never cleaned)? Fix each layer: keys, conditional state transitions, visibility timeouts longer than p99 processing, collapse IDs, and token hygiene.
</details>

<details class="q"><summary>Why drop an old one-time code instead of delivering it late?</summary>

A one-time code expires within minutes, and the user has probably requested a new one. Delivering the old code late confuses them (which code is valid?), costs money, and uses provider capacity that fresh codes need during a backlog. So transactional jobs carry a maximum age, and anything older is dropped and logged. Marketing messages have a looser deadline (a sale ending at midnight) but still shouldn't arrive after it.
</details>

<details class="q"><summary>Where would you put frequency caps, and what happens to capped notifications?</summary>

In the preference and render step, after deciding which user and category a notification is for and before fan-out to channels. Use per-user, per-category counters in Redis with a daily TTL, checked and incremented atomically. A capped notification isn't simply lost: it's recorded as suppressed (so analytics are honest), optionally folded into a later digest, and transactional categories are exempt from caps entirely.
</details>

## Traps

- One shared queue for one-time codes and marketing.
- Retrying forever (late codes and reminders are worse than none).
- Calling providers synchronously from the API.
- Ignoring preferences and legal opt-outs.
