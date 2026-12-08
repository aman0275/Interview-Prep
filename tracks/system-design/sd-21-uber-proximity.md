# Design Uber (ride hailing) and a proximity service
<!-- day: 11 | short: Uber and proximity -->

Ride hailing combines a firehose of location updates, real-time matching under contention (one driver, one ride), live tracking, and a trip state machine that must never lose money or state. The **proximity service** (Yelp, "restaurants near me") is the static cousin and a common warm-up. **Patterns:** location data, high writes, real-time updates, contention, surviving failures.

## Part 1: a proximity service (Yelp)

### Requirements and estimates
- Find businesses within a radius of a point, filtered by category, sorted by distance or rating. 200M businesses; 5,000 searches/s, ~20k/s peak. Business data changes rarely (hundreds of writes/s).

### Design
- **Read-heavy, mostly static data:** precompute a geospatial index and replicate it widely.
- Index: **geohash** strings stored with each business (index on `geohash` prefix) or an in-memory **quadtree** built from the business table, rebuilt periodically (minutes) and held by every search server (200M points × ~50 B ≈ 10 GB: fits in memory; shard by region if needed).
- Query: compute the user's geohash at a precision matching the radius, fetch businesses in that cell **plus its 8 neighbours**, filter by exact distance (haversine), apply category filters, rank, paginate.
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

## Part 2: Uber

### 1. Requirements

**Functional**
- Riders request a ride (pickup, destination, product type) and see an ETA and fare estimate.
- Nearby drivers get offers; one accepts; the rider sees the driver approaching in real time.
- Trip lifecycle: requested → matched → driver arriving → in progress → completed → paid.
- Drivers send their location continuously while online.

**Non-functional**
- Matching in **seconds**; location updates visible within ~2 s.
- **A driver is never assigned two rides; a rider never gets two drivers.**
- Trips and payments must be durable and correct; location data can be lossy.
- High availability, especially during peaks (Friday night, events, bad weather).

### 2. Estimates
- 5M drivers online at peak, each sending a location every 4 s → **~1.25M location updates/s**.
- 1M ride requests per hour at peak → ~300 requests/s (small but contended).
- Location payload ~100 B → 125 MB/s of updates; keep only the latest position in the hot path; archive history for analytics and disputes.

### 3. API
```
Driver:  WS   location {lat, lng, heading, ts}        (every 4 s)
         WS   ← offer {ride_id, pickup, eta, expires_in: 10s}
         POST /v1/rides/{id}/accept   POST /v1/rides/{id}/status {arrived|started|completed}
Rider:   POST /v1/rides {pickup, dropoff, product}   Idempotency-Key  -> {ride_id, status: SEARCHING}
         WS/SSE ← ride updates {status, driver, driver_location, eta}
         GET  /v1/estimates?pickup=&dropoff=         -> {fare, eta}
```

### 4. Data model
```
driver_locations  (in-memory index)  cell_id -> {driver_id: (lat, lng, ts, status)}    TTL ~30 s
drivers           driver_id -> status (OFFLINE|AVAILABLE|OFFERED|ON_TRIP), vehicle, rating, version
rides             ride_id -> rider_id, driver_id, status, pickup, dropoff, fare, timestamps, version
ride_events       ride_id, seq -> event (audit trail of the state machine)
location_history  (S3 / time-series) driver_id, ts, lat, lng           (analytics, disputes)
```

### 5. High-level design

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

### 6. Request flows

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

### 7. Deep dives

#### Deep dive 1: ingesting 1.25M location updates per second
- Drivers keep a persistent connection; gateways forward updates to the location service, which is **partitioned by geographic cell** so each instance owns a region's index.
- Keep only the **latest position** in memory (Redis with geo cells, or in-process per partition), with a TTL so offline drivers disappear automatically. No database write per update.
- Publish updates to Kafka for analytics, surge calculation, and trip tracking (the rider's view subscribes to the assigned driver's updates only).
- Clients can send less often when stationary and more often when moving fast.

#### Deep dive 2: the geo index (H3 / geohash)
- Map each location to an **H3 hexagon** (or geohash cell) at a resolution of a few hundred metres. Index: `cell → set of available drivers`.
- Search: the rider's cell plus rings of neighbouring cells (k-ring) until enough candidates are found; then compute **road-network ETA**, not straight-line distance (a driver across a river may be close but far by road).
- Moving drivers change cells: remove from the old cell, add to the new one, atomically per driver.

#### Deep dive 3: matching without double assignment
- Candidates are ranked by ETA (and other factors: rating, acceptance probability, vehicle type).
- Offers go out **one driver at a time** (or a small batch) with a short expiry; if declined or expired, try the next.
- **The critical section:** assigning the driver must be atomic. The ride service does a conditional update: `UPDATE drivers SET status='ON_TRIP', ride_id=? WHERE driver_id=? AND status IN ('AVAILABLE','OFFERED') AND version=?`. Only one ride can win; the loser moves to the next candidate. Similarly the ride itself moves `SEARCHING → MATCHED` only once.
- Alternatively, **partition matching by region**: one matcher owns each area (consistent hashing on cell), so decisions for a cell are serialised in one process; still persist the assignment atomically.
- Batch matching (collect requests for a second or two and solve an assignment problem across riders and drivers) improves global efficiency at peak.

#### Deep dive 4: the trip state machine and durability
- Ride states with allowed transitions; every transition is an event appended to `ride_events` and published (outbox) for payments, notifications, analytics.
- Each transition is idempotent and versioned (retries from flaky mobile networks are safe).
- Payment on completion runs through the payments service with an idempotency key per ride ([Payment system](#sd-22-payment-system)).

#### Deep dive 5: surge pricing
- Stream processing computes supply (available drivers) and demand (requests, app opens) per H3 cell per minute; a multiplier is derived per cell and smoothed over time.
- The quoted price is locked into the ride at request time (show the rider exactly what they agreed to).

#### Deep dive 6: availability and regions
- Rides are local: partition by city/region; each region runs its own stack (cells), so failure in one city doesn't affect others.
- If the matching service fails, requests queue briefly; if the location service loses state, it rebuilds within seconds from the next round of updates (state is ephemeral by design).

### 8. Monitoring
Match time, match rate, offer acceptance rate, location update lag, ETA accuracy, double-assignment attempts (should be zero successful), surge computation lag.

> **From your work** — Your emission-factor matching used Google Maps for location reconciliation and rapidfuzz to match locations, and the location resolver went from 5,553 DB queries to 11 by batching. That's the "make lookups cheap in the hot path" instinct behind keeping driver positions in memory instead of a database.

## Say it

> **30 seconds** — Drivers stream locations every few seconds over persistent connections; we keep only the latest position in an in-memory geo index keyed by H3 cells with TTLs, and stream updates to Kafka for analytics and surge. A ride request goes to a ride service that runs a durable state machine; matching searches nearby cells, ranks by road ETA, offers to drivers with a short expiry, and assigns atomically with a conditional update so a driver can't get two rides.

> **2 minutes** — Five million drivers updating every four seconds is over a million writes a second, so locations never hit a database: a location service partitioned by geography holds the latest position per driver in H3 hexagon cells with TTLs, and publishes to Kafka for trip tracking, history and surge pricing. A rider request is idempotent, creates a ride in SEARCHING with a locked price, and calls matching, which expands rings of neighbouring cells to collect candidates, ranks them by road-network ETA from the routing service, and offers to drivers one at a time with ten-second expiries. The acceptance is the critical section: a conditional update moves the driver from available to on-trip only if their version matches, so concurrent rides can't both win. Every ride transition is a versioned, idempotent event written with an outbox for notifications and payments. The rider sees the driver via a subscription to that one driver's location stream. Each city is an independent cell, so failures stay local.

## Follow-up questions

<details class="q"><summary>Two riders' requests pick the same nearest driver at the same moment. What happens?</summary>

Both matchers may offer, but only one assignment can commit: the conditional update on the driver row (status and version) succeeds for the first and fails for the second, which moves on to its next candidate. Better still, avoid double offers by marking the driver `OFFERED` (with expiry) when an offer is sent, and serialising matching per region. The rider never notices beyond a slightly longer search.
</details>

<details class="q"><summary>A driver's app loses network for 20 seconds mid-trip. What breaks?</summary>

Nothing durable: the trip state lives in the ride service. The driver's position goes stale (TTL may mark them as unknown); the rider's map shows the last known location with a "reconnecting" state. When the app reconnects it resyncs trip state and resumes updates; status changes made offline (e.g., "trip ended") are sent with idempotency keys and timestamps. Fare calculation uses the GPS trace collected on the device and uploaded later if needed.
</details>

<details class="q"><summary>How would you store location history for disputes and analytics without hurting the hot path?</summary>

Consume the Kafka location stream with a separate pipeline that batches points per driver and writes compressed Parquet files to S3 partitioned by date and city (or a time-series DB for recent days). Trip-level traces are assembled asynchronously and attached to the ride record. The hot path only touches the in-memory index.
</details>

## Traps

- Writing every location update to a relational database.
- Straight-line distance instead of road ETA for matching.
- Non-atomic driver assignment (check-then-set races).
- Querying only the rider's own geo cell.
