# Design a ticket booking system (Ticketmaster / BookMyShow) and a flash sale
<!-- day: 15 | short: Ticket booking -->

Booking systems test one hard thing: **many people competing for the same few scarce items**. Two people must never get the same seat, a held seat must come back if nobody pays, and the system must survive a famous artist going on sale with a million people pressing "Buy" at 10:00:00.

**Patterns:** contention on hot resources · distributed transactions · rate limiting and queues · consistency.

## The story: seat F12

Two friends in different cities, Leo and Ana, both want seat F12 for the final concert of a tour. They click it within the same 50 milliseconds. Each app checks "is F12 free?", each hears "yes", and each moves to the payment page.

If the system checks and then books in two steps, both pay and both get a ticket for F12. On the night, one of them is turned away at the door, after travelling across the country. That is the double booking, and the invariant this whole design protects.

Now multiply the crowd. When tickets open, two million people arrive in five minutes for 50,000 seats. Most of them will leave disappointed no matter what. The goal is that they're disappointed **quickly and fairly**, and that the site stays up for the people who do get through.

> **In the wild** — In November 2022, the Taylor Swift Eras Tour presale overwhelmed Ticketmaster: huge demand plus bot traffic caused crashes and long waits, and the general public sale was cancelled. It became the go-to example of why on-sales need a **virtual waiting room**, bot defences and pre-scaling, not just a fast database. Products like Queue-it and Cloudflare Waiting Room exist to provide exactly that front door.

## Phase 1. Understand

### Features
- Browse events, venues and showtimes; see a seat map with availability.
- Select seats, **hold** them for a few minutes while paying, then confirm.
- Pay; receive a ticket (QR code); cancel or refund within policy.
- For general admission or flash sales: buy N units of limited stock.

### Qualities
- **No double booking**, ever.
- Browsing is read-heavy and may be slightly stale; booking must be strongly consistent.
- Popular on-sales bring 10–100× normal traffic in the first minutes; degrade gracefully (a fair queue), don't fall over.
- Holds expire reliably; abandoned carts release seats.

### Numbers
- 100M users, 50K events a day, 1M bookings a day → **~12 bookings a second** on average.
- A mega on-sale: 2M users in 5 minutes for 50K seats → seat-map reads in the hundreds of thousands a second, but **only 50K successful writes**.

**Conclusion:** "Normal load is tiny. The design is about one invariant (no double booking) and shaping a short, enormous spike."

## Phase 2. Shape: entities and API

```text
events   event_id | name | venue_id | ...
shows    show_id | event_id | starts_at | sale_opens_at
seats    show_id | seat_id | section | row | number | price_tier | status (AVAILABLE/HELD/BOOKED) | hold_id | hold_expires_at | version
holds    hold_id | user_id | show_id | seat_ids | expires_at | status
bookings booking_id | user_id | show_id | seat_ids | amount | payment_id | status
```

Seats for one show live together (partitioned by `show_id`), so a booking touches one partition and one database transaction.

```http
GET  /events?city=&date=                        -> list (cached, CDN)
GET  /shows/{id}/seats                          -> seat map + availability (short cache)
POST /shows/{id}/holds   {seat_ids}             -> 201 {hold_id, expires_at} | 409 seats taken
POST /bookings           Idempotency-Key  {hold_id, payment_method}   -> {booking_id, status}
DELETE /holds/{id}                              -> release early
```

## Phase 3. Design: grow it

**Version 1:** a `seats` table, "check then insert a booking". Leo and Ana both get F12.

**Version 2:** make the claim **atomic** (a conditional update), and split booking into **hold** then **confirm**, so seats aren't locked while someone types their card number.

**Version 3:** protect the booking path from the crowd: a **waiting room**, rate limits, cached seat maps, an expiry sweeper and a saga for payment.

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

## Phase 4. Deepen

### Deep dive 1: preventing double booking

> **Bad** — **Check, then write.** `SELECT status` → "available" → `INSERT booking`. Leo and Ana both pass the check. Or a **pessimistic lock** (`SELECT … FOR UPDATE`) held while the user pays: correct, but it holds row locks for minutes, blocking everyone and exhausting connections.

> **Good** — **A Redis lock per seat** (`SET NX PX`) before writing. Fast, but locks can expire while work is still happening, and it's another moving part. Useful only as a pre-filter; you still need the database check.

> **Great** — **An atomic conditional update** in the inventory database:
> ```sql
> UPDATE seats SET status='HELD', hold_id=?, hold_expires_at=now()+interval '7 minutes'
> WHERE show_id=? AND seat_id IN (?)
>   AND (status='AVAILABLE' OR (status='HELD' AND hold_expires_at < now()));
> ```
> It succeeds only if rows updated = seats requested (all or nothing in one transaction). The database serialises contenders; the loser gets a 409 instantly, and no lock outlives the statement. **Confirm** is a second conditional update: `status='BOOKED' WHERE hold_id=? AND status='HELD'`. A unique constraint on `(show_id, seat_id)` in `bookings` is the final safety net.

| Approach | How | Trade-off |
|---|---|---|
| Pessimistic lock | `SELECT … FOR UPDATE`, then update | Simple; never hold it across a payment |
| **Atomic conditional update** | `UPDATE … WHERE status = 'AVAILABLE' OR hold expired` | No long locks; loser gets an instant 409 |
| Distributed lock per seat | Redis `SET NX PX` before writing | Extra part; locks can expire; pre-filter only |

### Deep dive 2: holds and expiry
- The hold is the **reservation pattern**: a short-lived claim with a TTL, so abandoned carts can't lock seats forever.
- Expiry needs no precise timer: the conditional update already treats an expired hold as available (`hold_expires_at < now()`). A background sweeper resets expired holds for tidiness and to refresh the seat-map cache.
- Payment must finish inside the hold window; extend once (bounded) if the provider is slow, otherwise the confirm fails and the payment is refunded.

> **Analogy** — A shop assistant putting a dress behind the counter "until 5 pm". It isn't sold, and nobody else can take it, but at 5:01 it goes back on the rail without anyone having to remember.

### Deep dive 3: surviving the on-sale spike

> **Bad** — **Let everyone in at once and autoscale.** Two million requests arrive in seconds; autoscaling reacts minutes later; the database is overwhelmed and *nobody* gets tickets.

> **Good** — **Rate limits at the gateway** per user and IP, and cached seat maps. Keeps the servers alive, but it's a lottery of 429 errors: people who refresh fastest (and bots) win.

> **Great** — **A front door that admits people at the speed the back can serve:**
> 1. **Waiting room:** at sale time, users land on a static queue page (CDN). Each gets a signed, timestamped queue token; a controller admits users at a fixed rate (say 2,000 a minute), randomised for early arrivals then FIFO. Admitted users get a short-lived access token checked at the gateway.
> 2. **Rate limits and bot checks**, and **one active hold per user per show**.
> 3. **Seat maps from cache**, a few seconds stale, updated by events; the true check is the conditional update.
> 4. **A stock gate for general admission:** an atomic Redis `DECR` (or check-and-decrement Lua script) before the database; if it goes negative, increment back and reject. The database stays the truth; reconcile the counter afterwards.
> 5. **Pre-scale** before the known start time: warm caches, scale pods, raise DB connection limits deliberately.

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
- A seat map may show a seat as free that was just taken; the hold returns 409 and the UI refreshes. Acceptable, because the write path is the truth.
- Push seat changes over WebSocket or SSE to people viewing the same show, so the map updates live and fewer people pick taken seats.
- Suggest "best available" seats server-side to spread choices and reduce collisions.

### Deep dive 5: payments and the saga
- Booking is a saga: hold seats → charge → confirm seats → issue ticket. Compensations: payment failed → release the hold; confirm failed (hold expired) → refund.
- The payment uses the hold ID as its idempotency key, so retries never double charge.
- Ticket issuance listens for `BookingConfirmed` via the outbox; tickets are signed QR codes that venues can validate offline.

## Wrap-up: failures, scaling and monitoring
- **Hot show partition:** one show's seats in one partition is a hotspot at on-sale; the waiting room keeps it within capacity. For huge general-admission events, shard the stock into buckets (10 counters of 5,000) and pick one at random.
- **Crash after charging, before confirming:** saga state is persisted; a recovery job finds paid-but-unconfirmed holds and completes or refunds them.
- **Monitor:** hold success rate, 409 rate, payments vs confirmations (must match), expired holds, queue wait time, oversell checks (must be zero).

> **From your work** — Your Kubernetes work at GreenStitch is relevant to the spike story: KEDA scaling pods 1 to 7 on Kafka (Event Hubs) consumer lag plus SQS depth, and Karpenter adding nodes. In an on-sale you'd pre-scale before the known start time instead of reacting, because reactive scaling arrives after the first wave. The concurrency controls you used (semaphores and bounded executors with `CallerRunsPolicy`) are the in-process version of admitting work at a rate the downstream can handle, which is what a waiting room does at the edge.

> **Remember this** — Hold with an atomic conditional update; TTL on holds; confirm with a second conditional update; payment keyed by the hold ID; saga with refunds. For on-sales: waiting room → token check → stock gate → database. Pre-scale; never trust autoscaling for a known spike.

## Say it

> **30 seconds** — Seats are held with an atomic conditional update in the inventory database, so only one request can move a seat from available to held; holds have a TTL so abandoned carts release seats automatically. Confirmation is a second conditional update after payment, with the hold ID as the payment idempotency key. For on-sales, a virtual waiting room admits users at the rate the booking tier can handle, a Redis counter gates general-admission stock, and seat maps are served from cache.

> **2 minutes** — Browsing is read-heavy, so event pages and seat maps come from CDN and cache, slightly stale. Booking is strongly consistent: seats for a show live in one partition, and a hold is `UPDATE seats SET status = HELD … WHERE status = AVAILABLE OR hold expired`, all seats in one transaction, succeeding only if every row updated. The loser gets a 409 instantly, with no long-held locks. The hold has a 7-minute expiry; the condition itself treats expired holds as free, and a sweeper tidies up. Confirm is a saga: charge with the hold ID as idempotency key, then conditionally flip HELD to BOOKED; if the hold expired and the seat went elsewhere, refund. For a flash sale, the danger is the stampede, so I put a waiting room in front that hands out signed queue tokens and admits a fixed rate, rate-limit per user, allow one active hold per user, gate stock with an atomic Redis decrement, and pre-scale before the known start time. Oversell is monitored and must be zero.

## Practice

<details class="q"><summary>Why not hold a database lock while the user pays?</summary>

Payment takes seconds to minutes and the user may abandon it. Holding row locks that long blocks everyone else, ties up connections, and risks lock timeouts and deadlocks. The hold pattern turns a long lock into a short write (status plus expiry), so the lock lasts milliseconds and the reservation lasts as long as the business rules want.
</details>

<details class="q"><summary>The Redis stock counter says 0 left but the database shows 3 unsold seats. What happened and is it a problem?</summary>

Some requests decremented Redis and then failed (payment failed, hold expired, crash) without incrementing back. It's safe (we under-sell, never over-sell) but loses revenue. Fix: holds that expire or fail increment the counter back; a reconciler periodically resets the counter from the database truth; release returned stock in a second wave.
</details>

<details class="q"><summary>How would you make the waiting room fair and resistant to bots?</summary>

Issue queue positions at a fixed moment (everyone who arrives before opening gets a random position, then FIFO after), sign tokens so they can't be forged or reused, bind them to a session or device, require a logged-in or verified account for high-demand sales, add bot checks before issuing tokens, and limit purchases per account. Admitted tokens expire quickly so they can't be shared.
</details>

<details class="q"><summary>Leo's payment succeeds 30 seconds after his hold expired, and Ana has already held F12. What happens?</summary>

The confirm step's conditional update (`WHERE hold_id = Leo's AND status = 'HELD'`) updates zero rows, because the seat now carries Ana's hold. The booking service marks Leo's booking failed and issues an automatic refund through the payment service (keyed by his hold ID, so it happens once), and tells him the seat was released. Ana is unaffected. To make this rare, the hold timer is shown clearly and extended once if the payment provider is slow.
</details>

<details class="q"><summary>How would you design a flash sale for 10,000 units of a phone, with no seat selection?</summary>

There are no individual seats, so the contended thing is a single stock count. Put a waiting room in front; gate with an atomic Redis decrement (sharded into several counters to avoid one hot key); on success, create an order in the database with a short payment window (the hold); if payment fails or times out, increment the stock back. The database order table with a per-user limit is the source of truth, and a reconciler corrects the Redis count. Show "sold out" from a static page as soon as the counters hit zero.
</details>

## Traps

- Checking availability with a SELECT and then updating (race condition).
- Holding database locks across payment.
- Relying only on Redis locks without a database check.
- Letting the whole crowd hit the booking service at once.
- No plan for paid-but-not-confirmed bookings.
