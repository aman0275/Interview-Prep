# Design a ticket booking system (Ticketmaster / BookMyShow) and a flash sale
<!-- day: 12 | short: Ticket booking -->

Booking systems test one hard thing: **many people competing for the same few scarce items**. Two people must never get the same seat, a held seat must come back if nobody pays, and the system must survive a popular show going on sale with a million people hitting "Buy" at 10:00:00. **Patterns:** contention on hot resources, distributed transactions, rate limiting and queues, consistency.

## 1. Requirements

**Functional**
- Browse events, venues and showtimes; see a seat map with availability.
- Select seats, **hold** them for a few minutes while paying, then confirm.
- Pay; receive a ticket (QR code); cancel or refund within policy.
- For "general admission" or flash sales: buy N units of a limited stock.

**Non-functional**
- **No double booking**, ever. That's the core invariant.
- Browsing is read-heavy and can be slightly stale; booking must be strongly consistent.
- Popular on-sales: 10–100× normal traffic in the first minutes; the system should degrade gracefully (a fair queue), not fall over.
- Holds expire reliably; abandoned carts must release seats.

## 2. Estimates
- 100M users, 50K events/day, 1M bookings/day → ~12 bookings/s average.
- A mega on-sale: 2M users arrive in 5 minutes for 50K seats → read load in the hundreds of thousands per second on seat maps, but **only 50K successful writes**. The challenge is shaping load, not storage.

## 3. API
```
GET  /events?city=&date=                        -> list (cached, CDN)
GET  /shows/{id}/seats                          -> seat map + availability (short cache)
POST /shows/{id}/holds   {seat_ids}             -> 201 {hold_id, expires_at} | 409 seats taken
POST /bookings           Idempotency-Key  {hold_id, payment_method}   -> {booking_id, status}
DELETE /holds/{id}                              -> release early
```

## 4. Data model
```
events   event_id | name | venue_id | ...
shows    show_id | event_id | starts_at | sale_opens_at
seats    show_id | seat_id | section | row | number | price_tier | status (AVAILABLE/HELD/BOOKED) | hold_id | hold_expires_at | version
holds    hold_id | user_id | show_id | seat_ids | expires_at | status
bookings booking_id | user_id | show_id | seat_ids | amount | payment_id | status
```
Seats for one show live together (partition by `show_id`), so a booking touches one partition and one database transaction.

## 5. High-level design

```flow
title: Ticket booking architecture
u: Users [client]
cdn: CDN\nevent pages [store]
wr: Waiting room\nvirtual queue
gw: API gateway\nrate limits [lb]
cat: Catalogue svc
c1: Search / cache [cache]
bk: Booking svc\nholds + confirm
db: Inventory DB\n(Postgres) [db]
pay: Payment svc
ex: Hold expiry\nworker [worker]
k: Booking events [queue]
tk: Tickets +\nnotifications [worker]
u -> cdn : browse
u -> wr : on-sale traffic
wr -> gw : admitted users
gw -> cat
cat -> c1
gw -> bk
bk -> db : conditional update
bk -> pay
ex -> db
bk --> k
k --> tk
```

## 6. Request flow

```seq
title: Hold, pay and confirm
participants: User, Booking svc, Inventory DB, Payment svc
User -> Booking svc: hold seats A1, A2
Booking svc -> Inventory DB: UPDATE … WHERE status = AVAILABLE
Inventory DB --> Booking svc: 2 rows updated: HELD until 10:07
Booking svc --> User: hold_id, 7-minute timer
User -> Booking svc: confirm (hold_id, Idempotency-Key)
Booking svc -> Payment svc: charge (key = hold_id)
Payment svc --> Booking svc: succeeded
Booking svc -> Inventory DB: HELD → BOOKED if hold still mine
Booking svc --> User: booking confirmed + ticket
```

## 7. Deep dives

### Deep dive 1: preventing double booking
Three options, in increasing order of what interviewers like to hear:

| Approach | How | Trade-off |
|---|---|---|
| Pessimistic lock | `SELECT … FOR UPDATE` on the seats, then update | Simple; holds row locks while the user thinks: never across a payment |
| **Atomic conditional update** (optimistic) | `UPDATE seats SET status='HELD', hold_id=?, hold_expires_at=now()+7m WHERE show_id=? AND seat_id IN (?) AND (status='AVAILABLE' OR (status='HELD' AND hold_expires_at < now()))`; success only if rows updated = seats requested | No long locks; the database serialises contenders; the loser gets a 409 instantly |
| Distributed lock (Redis `SET NX PX`) per seat | Lock before writing | Extra moving part; still need the DB check (locks can expire); use only as a pre-filter |

- Use the conditional update for **holds**, in one transaction for all seats of the request (all or nothing).
- **Confirm** is another conditional update: `status='BOOKED' WHERE hold_id=? AND status='HELD'`. If the hold already expired and someone else took the seat, refund automatically.
- A unique constraint on `(show_id, seat_id)` in the bookings table is a final safety net.

### Deep dive 2: holds and expiry
- The hold is the **reservation pattern**: a short-lived claim with a TTL, so the scarce item isn't locked forever by abandoned carts.
- Expiry doesn't need a precise timer: the conditional update already treats an expired hold as available (`hold_expires_at < now()`). A background sweeper resets expired holds for cleanliness and to update the seat map cache.
- Payment must finish within the hold window; extend the hold once if the payment provider is slow (bounded), otherwise the confirm fails and the payment is refunded.

### Deep dive 3: surviving the on-sale spike (flash sale)
1. **Waiting room / virtual queue:** at sale time, users land on a static queue page (CDN). Each gets a signed, timestamped queue token; a controller admits users at the rate the booking tier can handle (for example 2,000 per minute), randomised or FIFO for fairness. Admitted users get a short-lived access token checked at the gateway.
2. **Rate limiting** per user and per IP at the gateway; bot detection; one active hold per user per show.
3. **Read path offload:** seat maps served from a cache updated by events, a few seconds stale; the true check is the conditional update.
4. **Inventory counter for general admission:** a Redis counter `DECR stock` (or a Lua script that checks and decrements) gates entry before the database; if it goes negative, increment back and reject. The DB transaction remains the source of truth; reconcile the counter afterwards.
5. **Pre-scale** before a known on-sale: warm caches, scale pods (KEDA or HPA on queue depth), and raise DB connection limits deliberately.

```flow
title: Flash sale funnel
u: 2M users [client]
q: Waiting room\nqueue tokens
g: Gateway\ntoken check [lb]
r: Redis stock gate\nDECR [cache]
d: DB conditional\nupdate [db]
s: Sold out page [store]
u -> q
q -> g : admit 2K/min
g -> r
r -> d : stock left
r -> s : stock ≤ 0
```

### Deep dive 4: seat-map consistency and UX
- Seat maps may show a seat as free that was just taken; the hold call returns 409 and the UI refreshes. That's acceptable because the write path is the truth.
- Push seat changes over WebSocket or SSE to people viewing the same show, so the map updates live and fewer people pick taken seats.
- Suggest best available seats server-side to spread choices and reduce collisions.

### Deep dive 5: payments and the saga
- Booking is a saga: hold seats → charge → confirm seats → issue ticket. Compensations: payment failed → release hold; confirm failed (hold expired) → refund.
- The payment uses the hold ID as its idempotency key, so retries never double charge.
- Ticket issuance listens to `BookingConfirmed` via the outbox; tickets are signed QR codes validated offline at the venue.

## 8. Failures and scaling
- **Hot show partition:** one show's seats in one partition is a hotspot during on-sale; the waiting room keeps it within capacity. For huge general-admission events, shard the stock into buckets (10 counters of 5,000) and pick one at random.
- **Booking service crash after charge, before confirm:** the saga state is persisted; a recovery job finds paid-but-unconfirmed holds and completes or refunds them.
- **Monitoring:** hold success rate, 409 rate, payments vs confirmations (should match), expired holds, queue wait time, oversell checks (must be zero).

> **From your work** — Your Kubernetes work at GreenStitch is relevant to the spike story: KEDA scaling pods 1 to 7 on Kafka (Event Hubs) consumer lag plus SQS depth, and Karpenter adding nodes. In an on-sale you'd pre-scale before the known start time instead of reacting, because reactive scaling arrives after the first wave. The concurrency controls you used (semaphores and bounded executors with `CallerRunsPolicy`) are the in-process version of admitting work at a rate the downstream can handle, which is what a waiting room does at the edge.

## Say it

> **30 seconds** — Seats are held with an atomic conditional update in the inventory database, so only one request can move a seat from available to held; holds have a TTL so abandoned carts release seats automatically. Confirmation is a second conditional update after payment, with the hold ID as the payment idempotency key. For on-sales, a virtual waiting room admits users at the rate the booking tier can handle, a Redis counter gates general-admission stock, and seat maps are served from cache.

> **2 minutes** — Browsing is read-heavy, so event pages and seat maps come from CDN and cache, slightly stale. Booking is strongly consistent: seats for a show live in one partition, and a hold is `UPDATE seats SET status = HELD … WHERE status = AVAILABLE OR hold expired`, all seats in one transaction, succeeding only if every row updated. The loser gets a 409 instantly, with no long-held locks. The hold has a 7-minute expiry; the condition itself treats expired holds as free, and a sweeper tidies up. Confirm is a saga: charge with the hold ID as idempotency key, then conditionally flip HELD to BOOKED; if the hold expired and the seat went elsewhere, refund. For a flash sale, the danger is the stampede, so I put a waiting room in front that hands out signed queue tokens and admits a fixed rate, rate-limit per user, allow one active hold per user, gate stock with an atomic Redis decrement, and pre-scale before the known start time. Oversell is monitored and must be zero.

## Follow-up questions

<details class="q"><summary>Why not hold a database lock while the user pays?</summary>

Payment takes seconds to minutes and the user may abandon it. Holding row locks that long blocks everyone else, ties up connections, and risks lock timeouts and deadlocks. The hold pattern converts a long lock into a short write (status plus expiry), so the lock is held only for milliseconds and the reservation lasts as long as business rules want.
</details>

<details class="q"><summary>The Redis stock counter says 0 left but the database shows 3 unsold seats. What happened and is it a problem?</summary>

Some requests decremented Redis and then failed (payment failed, hold expired, crash) without incrementing back. It's safe (we under-sell, never over-sell) but loses revenue. Fix: holds that expire or fail increment the counter back; a reconciler periodically resets the counter from the database truth; release returned stock in a second wave.
</details>

<details class="q"><summary>How would you make the waiting room fair and resistant to bots?</summary>

Issue queue positions at a fixed moment (everyone who arrives before opening gets a random position, then FIFO after), sign tokens so they can't be forged or reused, bind them to a session or device, require a login or verified account for high-demand sales, add bot checks before issuing tokens, and limit purchases per account. Admitted tokens expire quickly so they can't be shared.
</details>

## Traps

- Checking availability with a SELECT and then updating (race condition).
- Holding database locks across payment.
- Relying only on Redis locks without a database check.
- Letting the whole crowd hit the booking service at once.
- No plan for paid-but-not-confirmed bookings.
