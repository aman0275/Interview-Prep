# Design Uber (ride hailing) and a proximity service
<!-- day: 14 | short: Uber and proximity -->

Ride hailing packs several hard problems into one app: a firehose of location updates, real-time matching where two riders compete for one driver, live tracking, and a trip state machine that must never lose state or money. We start with its calmer cousin, the **proximity service** ("restaurants near me", Yelp), which is a common warm-up and teaches the geo index you'll reuse for Uber.

**Patterns:** location data · high writes · real-time updates · contention · surviving failures.

## The story: two riders, one driver

It's 1 a.m. outside a stadium. Ten thousand people open the app at once. Priya and Sam are standing 20 metres apart, and the nearest free driver, Ali, is one street away. Both requests hit the matching system in the same millisecond, and both pick Ali.

If the system isn't careful, Ali's phone shows two pickups, or worse, both riders see "Ali is on his way" and one of them waits in the cold for a car that never comes. Meanwhile 50,000 drivers across the city are each sending their position every four seconds, and none of that can be allowed to slow down matching.

That's the interview: **ingest a huge stream of cheap, disposable data** (locations), and **make a small number of expensive decisions exactly once** (assignments).

> **In the wild** — Uber open-sourced **H3**, a grid of hexagons covering the earth, because hexagons have the same distance to all six neighbours, which makes "search the rings around me" clean. Uber also published how its early dispatch system split the world across servers by geography using consistent hashing (a library called Ringpop), so each area's matching ran in one place.

## Part 1. A proximity service (Yelp)

### Understand
- Find businesses within a radius of a point, filtered by category, sorted by distance or rating.
- 200M businesses; 5,000 searches a second, ~20k at peak. Business data changes rarely (hundreds of writes a second).
- **Conclusion:** "Read-heavy and mostly static, so precompute a geo index and copy it everywhere."

### Design
- **Index:** a **geohash** stored with each business (index on the geohash prefix), or an in-memory **quadtree** built from the business table, rebuilt every few minutes and held by every search server (200M points × ~50 B ≈ 10 GB: fits in memory; shard by region if needed).
- **Query:** compute the user's geohash at a precision matching the radius, fetch businesses in that cell **plus its 8 neighbours** (the user may stand near an edge), filter by exact distance (haversine), apply category filters, rank, paginate.
- Business details come from a separate cached business service; reviews from their own store.

```flow
title: Proximity search
c: App [client]
lb: Load balancer [lb]
ls: Location search\n(in-memory geo index)
bs: Business service
cache: Cache [cache]
db: Business DB\n(source of truth) [db]
bld: Index builder\n(periodic) [worker]
c -> lb
lb -> ls : nearby(lat, lng, r)
ls -> bs : hydrate IDs
bs -> cache
cache -> db : miss
db --> bld
bld --> ls : new index snapshot
```

> **Trap** — Searching only the user's own cell. Someone standing on the edge of a cell is closer to restaurants in the next cell than to most of their own. Always include the neighbours.

## Part 2. Uber

### Phase 1. Understand

#### Features
- Riders request a ride (pickup, destination, product type) and see an ETA and fare estimate.
- Nearby drivers get offers; one accepts; the rider watches the driver approach in real time.
- Trip lifecycle: requested → matched → driver arriving → in progress → completed → paid.
- Drivers send their location continuously while online.

#### Qualities
- Matching in **seconds**; location updates visible within ~2 s.
- **A driver is never assigned two rides; a rider never gets two drivers.**
- Trips and payments durable and correct; location data can be lossy.
- Highly available, especially at peaks (Friday night, events, bad weather).

#### Numbers
- 5M drivers online at peak, each sending a location every 4 s → **~1.25M location updates a second**.
- 1M ride requests an hour at peak → **~300 requests a second**: small, but contended.
- ~100 B per update → 125 MB/s; keep only the latest position in the hot path; archive history for analytics and disputes.

**Conclusion:** "Two very different workloads: over a million disposable location writes a second, and a few hundred matches a second that must be exactly right. I'll keep them on separate paths."

### Phase 2. Shape: entities and API

```text
driver_locations  (in-memory index)  cell_id -> {driver_id: (lat, lng, ts, status)}    TTL ~30 s
drivers           driver_id -> status (OFFLINE|AVAILABLE|OFFERED|ON_TRIP), vehicle, rating, version
rides             ride_id -> rider_id, driver_id, status, pickup, dropoff, fare, timestamps, version
ride_events       ride_id, seq -> event (audit trail of the state machine)
location_history  (S3 / time-series) driver_id, ts, lat, lng           (analytics, disputes)
```

```text
Driver:  WS   location {lat, lng, heading, ts}        (every 4 s)
         WS   ← offer {ride_id, pickup, eta, expires_in: 10s}
         POST /v1/rides/{id}/accept   POST /v1/rides/{id}/status {arrived|started|completed}
Rider:   POST /v1/rides {pickup, dropoff, product}   Idempotency-Key  -> {ride_id, status: SEARCHING}
         WS/SSE ← ride updates {status, driver, driver_location, eta}
         GET  /v1/estimates?pickup=&dropoff=         -> {fare, eta}
```

### Phase 3. Design: grow it

**Version 1:** drivers `POST` their location to a `drivers` table; matching runs `SELECT … ORDER BY distance LIMIT 10`. At 1.25M writes a second the database melts, and the distance query scans everything.

**Version 2:** keep only the **latest** location **in memory**, indexed by **geo cell**, with a TTL. Matching asks for drivers in nearby cells. Now the firehose is cheap.

**Version 3:** add a **ride service** with a durable state machine, **atomic assignment**, a routing service for real ETAs, and a stream for surge and history:

```flow
title: Ride-hailing architecture
d: Driver app [client]
r: Rider app [client]
gw: Gateway\n(WebSockets)
loc: Location service
geo: Geo index\n(H3 cells, Redis) [cache]
k: Location stream\n(Kafka) [queue]
rs: Ride service\n(state machine)
rdb: Rides DB [db]
mt: Matching service
eta: ETA / routing service
pr: Pricing (surge)
pay: Payments [ext]
an: Analytics, history [store]
d -> gw : location every 4 s
r -> gw
gw -> loc
loc -> geo : update cell
loc --> k
k --> an
k --> pr : supply per cell
gw -> rs : ride request
rs -> rdb
rs -> mt : find driver
mt -> geo : nearby available
mt -> eta : rank by ETA
rs --> pay : on completion
```

```seq
title: Requesting and matching a ride
participants: Rider, Ride svc, Matching, Driver
Rider -> Ride svc: request (idempotency key)
Ride svc -> Ride svc: ride SEARCHING; price quote
Ride svc -> Matching: find driver for ride
Matching -> Matching: nearby cells, rank by ETA
Matching -> Driver: offer (expires in 10 s)
Driver -> Ride svc: accept
Ride svc -> Ride svc: atomic: driver AVAILABLE→ON_TRIP
Ride svc --> Driver: confirmed, navigate to pickup
Ride svc --> Rider: matched: driver, ETA, live location
```

### Phase 4. Deepen

#### Deep dive 1: ingesting 1.25M location updates a second
- Drivers keep a persistent connection; gateways forward updates to the location service, **partitioned by geographic cell** so each instance owns a region's index.
- Keep only the **latest position** in memory (Redis geo cells, or in-process per partition), with a TTL so drivers who go offline disappear automatically. No database write per update.
- Publish updates to Kafka for analytics, surge and trip tracking (a rider's map subscribes only to their assigned driver's updates).
- Clients send less often when stationary and more often when moving fast.

#### Deep dive 2: the geo index (H3 / geohash)
- Map each location to an **H3 hexagon** (or geohash cell) a few hundred metres across. Index: `cell → set of available drivers`.
- Search the rider's cell, then rings of neighbouring cells (k-ring) until there are enough candidates; then rank by **road-network ETA**, not straight-line distance (a driver across a river may be close as the crow flies and 15 minutes by road).
- Moving drivers change cells: remove from the old cell and add to the new one, atomically per driver.

#### Deep dive 3: matching without double assignment (the stadium story)

> **Bad** — **Check, then set.** Read "is Ali available?" → yes → assign. Two matchers read "yes" at the same moment and both assign Ali.

> **Good** — **A conditional update.** `UPDATE drivers SET status='ON_TRIP', ride_id=? WHERE driver_id=? AND status IN ('AVAILABLE','OFFERED') AND version=?`. Only one ride can win; the loser moves to its next candidate. The ride itself moves `SEARCHING → MATCHED` only once, the same way.

> **Great** — **Avoid the collision and still guard it.** Mark a driver `OFFERED` (with an expiry) the moment an offer goes out, so other matchers skip them; send offers to one driver at a time (or a small batch) with a 10-second expiry; **partition matching by region** so one matcher owns each area and decisions there are serialised; keep the conditional update as the final safety net. At peak, **batch matching** (collect a second or two of requests and solve the assignment across all riders and drivers) gives better overall pickup times than greedy one-by-one matching.

#### Deep dive 4: the trip state machine and durability
- Rides have states with allowed transitions; every transition is an event appended to `ride_events` and published through an outbox for payments, notifications and analytics.
- Each transition is idempotent and versioned, so retries from flaky mobile networks are safe.
- Payment at completion goes through the payments service with an idempotency key per ride ([Payment system](#sd-22-payment-system)).

#### Deep dive 5: surge pricing
- A stream job computes supply (available drivers) and demand (requests, app opens) per H3 cell per minute; a multiplier is derived per cell and smoothed over time so prices don't flicker.
- The quoted price is **locked into the ride** at request time: the rider pays what they agreed to.

#### Deep dive 6: availability and regions
- Rides are local: partition by city or region; each runs its own stack, so a failure in one city doesn't touch others.
- If matching fails, requests queue briefly. If the location service loses its state, it rebuilds within seconds from the next round of updates: that state is **ephemeral by design**.

### Wrap-up: monitoring
Match time, match rate, offer acceptance rate, location update lag, ETA accuracy, double-assignment attempts (zero should succeed), surge computation lag.

> **From your work** — Your emission-factor matching used Google Maps for location reconciliation and rapidfuzz to match locations, and the location resolver went from 5,553 DB queries to 11 by batching. That's the "make lookups cheap in the hot path" instinct behind keeping driver positions in memory instead of a database.

> **Remember this** — Locations: latest only, in memory, by H3 cell, with TTLs, streamed to Kafka. Matching: nearby rings, rank by road ETA, offer with expiry, assign with a conditional update. Trips: a versioned, idempotent state machine with an outbox. Each city is its own cell.

## Say it

> **30 seconds** — Drivers stream locations every few seconds over persistent connections; we keep only the latest position in an in-memory geo index keyed by H3 cells with TTLs, and stream updates to Kafka for analytics and surge. A ride request goes to a ride service that runs a durable state machine; matching searches nearby cells, ranks by road ETA, offers to drivers with a short expiry, and assigns atomically with a conditional update so a driver can't get two rides.

> **2 minutes** — Five million drivers updating every four seconds is over a million writes a second, so locations never hit a database: a location service partitioned by geography holds the latest position per driver in H3 hexagon cells with TTLs, and publishes to Kafka for trip tracking, history and surge pricing. A rider request is idempotent, creates a ride in SEARCHING with a locked price, and calls matching, which expands rings of neighbouring cells to collect candidates, ranks them by road-network ETA from the routing service, and offers to drivers one at a time with ten-second expiries. The acceptance is the critical section: a conditional update moves the driver from available to on-trip only if their version matches, so concurrent rides can't both win. Every ride transition is a versioned, idempotent event written with an outbox for notifications and payments. The rider sees the driver via a subscription to that one driver's location stream. Each city is an independent cell, so failures stay local.

## Practice

<details class="q"><summary>Two riders' requests pick the same nearest driver at the same moment. What happens?</summary>

Both matchers may offer, but only one assignment can commit: the conditional update on the driver row (status and version) succeeds for the first and fails for the second, which moves on to its next candidate. Better still, avoid double offers by marking the driver `OFFERED` (with expiry) when an offer is sent, and serialising matching per region. The rider never notices beyond a slightly longer search.
</details>

<details class="q"><summary>A driver's app loses network for 20 seconds mid-trip. What breaks?</summary>

Nothing durable: the trip state lives in the ride service. The driver's position goes stale (the TTL may mark them unknown); the rider's map shows the last known location with a "reconnecting" state. When the app reconnects it resyncs trip state and resumes updates; status changes made offline (for example "trip ended") are sent with idempotency keys and timestamps. Fare calculation can use the GPS trace collected on the device and uploaded afterwards.
</details>

<details class="q"><summary>How would you store location history for disputes and analytics without hurting the hot path?</summary>

Consume the Kafka location stream with a separate pipeline that batches points per driver and writes compressed Parquet files to S3, partitioned by date and city (or a time-series database for recent days). Trip-level traces are assembled asynchronously and attached to the ride record. The hot path only ever touches the in-memory index.
</details>

<details class="q"><summary>Why hexagons (H3) rather than square geohash cells?</summary>

A hexagon's six neighbours are all the same distance from its centre, so "search the ring around me" covers an even circle-like area. A square has four edge neighbours and four corner neighbours at different distances, so rings are lopsided. Geohash also has awkward edges where neighbouring cells have very different prefixes. Geohash is still fine (and simpler, since databases support it); H3 is nicer for analytics like surge per area. Either works if you search neighbours.
</details>

<details class="q"><summary>The driver accepts, but the accept request times out on their phone. They tap again. What happens?</summary>

The accept carries the ride ID (and an idempotency key). The first request may already have committed the conditional update; the retry finds the driver already `ON_TRIP` for *this* ride and returns the same success instead of an error. If the first request never arrived, the retry performs the assignment, provided the offer hasn't expired. Either way the driver ends up with exactly one confirmed ride.
</details>

## Traps

- Writing every location update to a relational database.
- Straight-line distance instead of road ETA for matching.
- Non-atomic driver assignment (check-then-set races).
- Querying only the rider's own geo cell.
