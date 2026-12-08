# Rate limiting, throttling and back-pressure

## Understand

Every system has a capacity. **Rate limiting** caps how much a client can ask for, to protect the system and share it fairly. **Throttling** is the act of slowing or rejecting requests over the limit. **Back-pressure** is a consumer telling a producer to slow down. **Load shedding** is dropping work when the whole system is overloaded, whoever sent it.

**Why rate limiting exists.** Without it, a single client can hurt everyone: a buggy script retrying in a tight loop, a scraper downloading your catalogue, an attacker guessing passwords, or one big customer whose batch job uses all your database capacity during everyone else's working day. Rate limits give each client a fair share, keep costs predictable (especially when each request costs you money, like an LLM call), and block abuse cheaply before it reaches expensive code.

> **Analogy** — A theme park ride. **Rate limiting** is "each ticket holder can ride 5 times an hour". **Back-pressure** is the queue barrier: when the queue is full, the entrance closes and people wait outside instead of crushing in. **Load shedding** is closing the ride to new visitors entirely when the park is dangerously crowded, whatever tickets they hold.

| Term | Who decides | Scope | Example |
|---|---|---|---|
| Rate limiting | Policy per client/key | Fairness, abuse, cost | 100 requests/min per API key |
| Throttling | Enforcement of a limit | Same | Return 429 |
| Back-pressure | The slow consumer | Flow between components | Bounded queue blocks producer; Kafka consumer stops polling |
| Load shedding | The overloaded server | Whole service health | Drop low-priority requests when CPU > 90% |

## The algorithms

### Token bucket (the default)
A bucket holds up to **B** tokens and refills at **R** tokens per second. Each request takes a token; no token, reject. Allows **bursts** up to B while enforcing an average rate R. Used by AWS API Gateway, Stripe, most API platforms.

**Walk through it.** Capacity B = 10, refill R = 1 token per second.

```
t=0    bucket 10   client sends 10 requests at once → all allowed (burst), bucket 0
t=0.5  bucket 0.5  request → rejected (needs 1 token)
t=1    bucket 1    request → allowed, bucket 0
t=30   bucket 10   (refilled to the cap; it never goes above 10)
```

Two numbers per client (`tokens`, `last refill time`) and no background job: on each request you compute how many tokens have refilled since last time (`elapsed × R`, capped at B). That's why it's cheap and popular. **B** controls burst tolerance, **R** the long-term rate: pick them separately (for example "average 10/s, bursts of 50").

### Leaky bucket
Requests enter a queue that drains at a fixed rate. Smooths output into a constant stream; bursts wait (or overflow). Good for protecting a downstream that needs a steady rate.

**Token vs leaky bucket in one sentence.** A token bucket lets a burst *through* (up to B) and then limits; a leaky bucket makes the burst *wait* and releases it at a constant pace. Use leaky when the thing you protect can't handle bursts at all (a fragile partner API, a printer, an SMS gateway).

### Fixed window counter
Count requests per key per window (`user:42:202612081405`). Simple and cheap, but allows **2× the limit** at window boundaries (100 at 14:05:59 + 100 at 14:06:00).

```
limit 100/min      window 14:05            window 14:06
                   ........[100 requests]|[100 requests]........
                                  14:05:59 | 14:06:00
                   → 200 requests inside two seconds, yet each window is "within limit"
```

### Sliding window log
Store each request's timestamp (Redis sorted set); count those within the last window. Exact, but memory grows with request rate.

### Sliding window counter
Weighted blend of the current and previous fixed windows: `count = current + previous × (overlap fraction)`. Nearly exact, cheap. Cloudflare's approach.

**Example.** Limit 100/min. It's 14:06:15, so we're 25% into the current window and the previous window still overlaps 75% of the last 60 seconds. Previous window had 80 requests, current has 30. Estimated count = 30 + 80 × 0.75 = 90. Under 100, so allow. It assumes the previous window's requests were spread evenly, which is close enough in practice.

| Algorithm | Bursts | Accuracy | Memory | Notes |
|---|---|---|---|---|
| Token bucket | Allows up to B | Good | 2 numbers per key | Most common for APIs |
| Leaky bucket | Smoothed | Good | Queue | Constant output rate |
| Fixed window | 2× at edges | Low | 1 counter | Simplest |
| Sliding log | None | Exact | One entry per request | Expensive at volume |
| Sliding counter | Small | Near exact | 2 counters | Best balance |

<details class="q"><summary>Interview: which rate-limiting algorithm would you choose and why?</summary>

For an API, a token bucket by default: it's cheap (two numbers per client), it allows natural bursts (a page load firing ten requests at once) while enforcing an average rate, and it's what most API platforms use, so clients understand it. If the requirement is a strict "no more than N in any rolling minute" (for example a contractual limit), a sliding window counter gives near-exact results cheaply. If I'm protecting a downstream that needs a steady pace, a leaky bucket or a queue with a fixed drain rate. I'd only use a fixed window when simplicity matters more than the boundary burst.

**Follow-up: what key do you rate-limit on?** The most specific identity available: API key or user ID for authenticated traffic, tenant for plan-based limits, IP only for anonymous traffic (and carefully, because many users can share an IP behind a NAT or corporate proxy). Often several limits apply at once: per IP at the edge, per key at the gateway, per operation (login, export) in the service.

</details>

## Distributed rate limiting

With 20 API instances, per-instance limits don't give a global limit. Options:

1. **Central store (Redis) with an atomic Lua script** per request: read tokens, refill based on elapsed time, decrement, set TTL. Accurate; adds about a millisecond and a dependency.
2. **Local limits = global ÷ instances:** no coordination, inaccurate when traffic is uneven or instances scale.
3. **Hybrid:** local token buckets that sync with Redis periodically, or that lease batches of tokens. Fast and nearly accurate.

**Why the Lua script, not separate commands.** If the code does `GET tokens`, computes, then `SET tokens` as separate commands, two instances can both read "1 token left", both allow, and both write 0: the client got two requests for one token. A Lua script runs as a single atomic operation inside Redis (remember, Redis executes one command at a time), so the read-modify-write can't interleave.

```lua
-- token bucket in Redis, called with EVALSHA (atomic)
local tokens = tonumber(redis.call('HGET', KEYS[1], 'tokens') or ARGV[2])   -- ARGV[2] = capacity
local ts     = tonumber(redis.call('HGET', KEYS[1], 'ts') or ARGV[3])       -- ARGV[3] = now (ms)
tokens = math.min(ARGV[2], tokens + (ARGV[3] - ts) * ARGV[1] / 1000)        -- ARGV[1] = refill/s
local allowed = tokens >= 1
if allowed then tokens = tokens - 1 end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', ARGV[3])
redis.call('PEXPIRE', KEYS[1], 60000)
return allowed and 1 or 0
```

**Token leasing (the hybrid), explained.** Instead of calling Redis on every request, each instance takes, say, 20 tokens from the central bucket at once and spends them locally. When it runs out it leases more. Redis traffic drops 20×, latency is near zero, and the global limit is exceeded by at most "20 × number of instances" in the worst case, which is usually acceptable.

**Fail open or fail closed** if Redis is down? For abuse protection on public endpoints, usually fail open with a conservative local limit, so an outage of the limiter doesn't become an outage of the API. For cost-critical paid limits, maybe fail closed. Say which and why.

## Where to rate-limit
- **Edge / WAF / CDN:** IP-based limits and bot protection (AWS WAF rate-based rules, Cloudflare).
- **API gateway:** per API key or tenant, with usage plans (API Gateway, Kong, Envoy's global rate limit service).
- **Service level:** per user or per expensive operation (login attempts, report generation).
- **Outbound:** limit your calls to third-party APIs to stay under *their* quota (a token bucket per vendor).

**Why limit at several layers.** Each layer is cheap where it is and protects the next. The edge stops floods before they cost you any compute. The gateway enforces business plans. The service protects specific expensive operations that the gateway can't see (a cheap-looking `POST /reports` that runs a 30-second query). Outbound limits protect you from being banned by partners.

## Communicating limits
Return **HTTP 429 Too Many Requests** with `Retry-After`, and headers like `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` so good clients can back off. Use 503 for server overload (load shedding) rather than 429.

```
HTTP/1.1 429 Too Many Requests
Retry-After: 12
RateLimit-Limit: 1000
RateLimit-Remaining: 0
RateLimit-Reset: 12
```

> **From your work** — You rate-limited the authenticate endpoint in Spring Security as part of security hardening, alongside 5-minute tokens and an unlock cron. Good example of a per-operation limit against brute force.

## Back-pressure in practice

### Understand
Without back-pressure, a fast producer fills an unbounded buffer until memory runs out, latency rises without limit, or data is dropped at random. Back-pressure pushes the slowdown upstream to a place that can handle it (or to the client, as 429/503).

**Why unbounded buffers are dangerous.** Suppose requests arrive at 1,000/s and you can process 800/s. With an unbounded in-memory queue, the queue grows by 200 every second. After 10 minutes it holds 120,000 items: every new request waits 150 seconds (long after the client gave up), memory climbs, garbage collection thrashes, and eventually the process dies with out-of-memory, losing everything in the queue. A bounded queue turns that slow death into an immediate, visible signal: "full, slow down", which the producer can act on.

### Mechanisms
- **Bounded queues** with blocking or rejection (`ThreadPoolExecutor` with a bounded queue and `CallerRunsPolicy`, which makes the submitting thread do the work and so naturally slows the producer).
- **Pull-based consumption:** Kafka and SQS consumers only take what they can handle. The broker holds the backlog.
- **Reactive streams:** `request(n)` demand signalling (Project Reactor, RxJava, Akka Streams).
- **TCP flow control** and HTTP/2 flow-control windows.
- **Concurrency limits:** adaptive limiters (Netflix's concurrency-limits library, Envoy's adaptive concurrency) cut concurrency when latency rises.

**Why pull-based messaging is back-pressure for free.** With a push system, the broker decides the pace and can overwhelm a consumer. With Kafka or SQS, the consumer only asks for more when it's ready. If it slows down, the backlog simply stays in the broker (as lag or queue depth), which is durable, visible and the right signal for autoscaling. Nothing piles up in the consumer's memory.

> **From your work** — Your async executor was core 20, max 40, queue 500 with `CallerRunsPolicy`: when the queue fills, the caller runs the task, which slows intake instead of dropping work or growing memory. And the Kafka listener's semaphore stopped polling when all slots were busy, so the backlog stayed in Kafka as lag. Two textbook back-pressure designs; use them.

## Load shedding and priorities
When the whole service is overloaded, decide **what to drop**:
- Shed at the **front door**, before doing expensive work.
- Prioritise: critical (checkout, login) > normal > best effort (prefetch, analytics).
- Shed by queue time: if a request waited longer than its client's timeout, drop it; the client has given up anyway.
- Degrade features before failing requests.

**Why shedding improves throughput.** An overloaded server that accepts everything spends its capacity on requests that will time out anyway, so *nothing* completes in time: **goodput** (useful completed work) collapses to zero. A server that rejects 30% of requests quickly can complete the other 70% on time. Rejecting early and cheaply is what keeps a service useful under overload.

## Say it

> **30 seconds** — I'd use a token bucket per client key: it allows short bursts but enforces an average rate. For a fleet of instances I keep the state in Redis and update it with an atomic Lua script, and return 429 with `Retry-After` when a client is over. Rate limiting protects fairness; separately I want back-pressure and load shedding so the service protects itself when total load is too high, regardless of who's sending it.

> **2 minutes** — I think of three separate protections. Rate limiting is per client: I use a token bucket keyed by API key or user, which allows short bursts but enforces an average rate, and I enforce it at several layers, IP limits at the edge, plan limits at the gateway and per-operation limits like login attempts in the service. Across many instances the bucket lives in Redis and is updated by an atomic Lua script, or with token leasing if latency matters, and I decide explicitly whether to fail open or closed if Redis is down. Over-limit requests get a 429 with `Retry-After` and rate-limit headers. Back-pressure is between components: bounded queues, pull-based consumers, `CallerRunsPolicy`, so a slow stage slows its producer instead of building an unbounded buffer. And load shedding is the last line: when the service as a whole is overloaded, reject low-priority work early with a 503 so that critical requests still finish in time.

<details class="q"><summary>Design a rate limiter for a public API: 1,000 requests per minute per API key, 50 API servers, low latency.</summary>

Token bucket per API key, capacity 1,000 (or a smaller burst like 200 if we don't want a full minute's worth at once), refill about 16.7 tokens/s. State in a Redis Cluster keyed by `rl:{apiKey}`, updated atomically by a Lua script (one round trip, ~1 ms). To cut latency and Redis load, each server keeps a local bucket that leases tokens from Redis in small batches (for example 20 at a time). Limits and plans live in config, cached locally. Responses carry `RateLimit-*` headers; over-limit returns 429 with `Retry-After`. If Redis is unavailable, fail open to a local per-instance limit of 1,000 ÷ 50 per key, with an alert. Edge WAF rules catch IP-level floods before they reach us. Metrics: rejections per key, Redis latency, and top keys by rate, to spot abuse.

**Follow-up: one customer is very hot and their key overloads one Redis shard.** With leasing, their traffic to Redis is already divided by the lease size; I can increase the lease for that key, or split their bucket into N sub-buckets (`rl:{key}:1..N`) each holding 1/N of the limit, with each server using one sub-bucket.

</details>

<details class="q"><summary>A partner's API allows you 10 requests per second, and your burst of jobs keeps getting 429s from them. What do you do?</summary>

Put an outbound limiter in front of all calls to that partner: a shared token bucket (in Redis, since many workers call them) at slightly under 10/s. Route those calls through a queue so bursts wait instead of failing, with workers pulling at the allowed rate. Respect their `Retry-After` on 429, with exponential backoff and jitter. Batch requests if their API supports it, and cache responses where possible. Alert if the queue's age exceeds the business SLA.

</details>

<details class="q"><summary>Interview: what's the difference between rate limiting and load shedding? Give an example where you need both.</summary>

Rate limiting enforces a per-client policy regardless of how busy the system is: client A gets 100/min even if the servers are idle. Load shedding reacts to the system's own health regardless of who's asking: when CPU or queue time is too high, drop low-priority work from anyone. You need both because they fail differently: rate limits stop one client from hogging capacity, but if a thousand well-behaved clients all arrive at once (a launch, a news spike), every one of them is within its limit and the service is still overloaded. Load shedding handles that case by keeping checkout and login working while shedding recommendations and analytics.

</details>

## Traps
- Per-instance limits presented as global limits.
- Fixed windows without mentioning the boundary burst.
- Read-then-write counters in Redis without atomicity (race lets clients exceed the limit).
- Retrying 429s immediately, without backoff.
- Confusing rate limiting (per client) with load shedding (system-wide).
- Rate-limiting by IP alone for authenticated APIs (users behind one corporate NAT share a limit).
