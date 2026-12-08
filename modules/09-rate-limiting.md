# Rate limiting, throttling and back-pressure

## Understand

Every system has a capacity. **Rate limiting** caps how much a client can ask for, to protect the system and share it fairly. **Throttling** is the act of slowing or rejecting requests over the limit. **Back-pressure** is a consumer telling a producer to slow down. **Load shedding** is dropping work when the whole system is overloaded, whoever sent it.

| Term | Who decides | Scope | Example |
|---|---|---|---|
| Rate limiting | Policy per client/key | Fairness, abuse, cost | 100 requests/min per API key |
| Throttling | Enforcement of a limit | Same | Return 429 |
| Back-pressure | The slow consumer | Flow between components | Bounded queue blocks producer; Kafka consumer stops polling |
| Load shedding | The overloaded server | Whole service health | Drop low-priority requests when CPU > 90% |

## The algorithms

### Token bucket (the default)
A bucket holds up to **B** tokens and refills at **R** tokens per second. Each request takes a token; no token, reject. Allows **bursts** up to B while enforcing an average rate R. Used by AWS API Gateway, Stripe, most API platforms.

### Leaky bucket
Requests enter a queue that drains at a fixed rate. Smooths output into a constant stream; bursts wait (or overflow). Good for protecting a downstream that needs a steady rate.

### Fixed window counter
Count requests per key per window (`user:42:202612081405`). Simple and cheap, but allows **2× the limit** at window boundaries (100 at 14:05:59 + 100 at 14:06:00).

### Sliding window log
Store each request's timestamp (Redis sorted set); count those within the last window. Exact, but memory grows with request rate.

### Sliding window counter
Weighted blend of the current and previous fixed windows: `count = current + previous × (overlap fraction)`. Nearly exact, cheap. Cloudflare's approach.

| Algorithm | Bursts | Accuracy | Memory | Notes |
|---|---|---|---|---|
| Token bucket | Allows up to B | Good | 2 numbers per key | Most common for APIs |
| Leaky bucket | Smoothed | Good | Queue | Constant output rate |
| Fixed window | 2× at edges | Low | 1 counter | Simplest |
| Sliding log | None | Exact | One entry per request | Expensive at volume |
| Sliding counter | Small | Near exact | 2 counters | Best balance |

## Distributed rate limiting

With 20 API instances, per-instance limits don't give a global limit. Options:

1. **Central store (Redis) with an atomic Lua script** per request: read tokens, refill based on elapsed time, decrement, set TTL. Accurate; adds about a millisecond and a dependency.
2. **Local limits = global ÷ instances:** no coordination, inaccurate when traffic is uneven or instances scale.
3. **Hybrid:** local token buckets that sync with Redis periodically, or that lease batches of tokens. Fast and nearly accurate.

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

**Fail open or fail closed** if Redis is down? For abuse protection on public endpoints, usually fail open with a conservative local limit, so an outage of the limiter doesn't become an outage of the API. For cost-critical paid limits, maybe fail closed. Say which and why.

## Where to rate-limit
- **Edge / WAF / CDN:** IP-based limits and bot protection (AWS WAF rate-based rules, Cloudflare).
- **API gateway:** per API key or tenant, with usage plans (API Gateway, Kong, Envoy's global rate limit service).
- **Service level:** per user or per expensive operation (login attempts, report generation).
- **Outbound:** limit your calls to third-party APIs to stay under *their* quota (a token bucket per vendor).

## Communicating limits
Return **HTTP 429 Too Many Requests** with `Retry-After`, and headers like `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` so good clients can back off. Use 503 for server overload (load shedding) rather than 429.

> **From your work** — You rate-limited the authenticate endpoint in Spring Security as part of security hardening, alongside 5-minute tokens and an unlock cron. Good example of a per-operation limit against brute force.

## Back-pressure in practice

### Understand
Without back-pressure, a fast producer fills an unbounded buffer until memory runs out, latency rises without limit, or data is dropped at random. Back-pressure pushes the slowdown upstream to a place that can handle it (or to the client, as 429/503).

### Mechanisms
- **Bounded queues** with blocking or rejection (`ThreadPoolExecutor` with a bounded queue and `CallerRunsPolicy`, which makes the submitting thread do the work and so naturally slows the producer).
- **Pull-based consumption:** Kafka and SQS consumers only take what they can handle. The broker holds the backlog.
- **Reactive streams:** `request(n)` demand signalling (Project Reactor, RxJava, Akka Streams).
- **TCP flow control** and HTTP/2 flow-control windows.
- **Concurrency limits:** adaptive limiters (Netflix's concurrency-limits library, Envoy's adaptive concurrency) cut concurrency when latency rises.

> **From your work** — Your async executor was core 20, max 40, queue 500 with `CallerRunsPolicy`: when the queue fills, the caller runs the task, which slows intake instead of dropping work or growing memory. And the Kafka listener's semaphore stopped polling when all slots were busy, so the backlog stayed in Kafka as lag. Two textbook back-pressure designs; use them.

## Load shedding and priorities
When the whole service is overloaded, decide **what to drop**:
- Shed at the **front door**, before doing expensive work.
- Prioritise: critical (checkout, login) > normal > best effort (prefetch, analytics).
- Shed by queue time: if a request waited longer than its client's timeout, drop it; the client has given up anyway.
- Degrade features before failing requests.

## Say it

> **30 seconds** — I'd use a token bucket per client key: it allows short bursts but enforces an average rate. For a fleet of instances I keep the state in Redis and update it with an atomic Lua script, and return 429 with `Retry-After` when a client is over. Rate limiting protects fairness; separately I want back-pressure and load shedding so the service protects itself when total load is too high, regardless of who's sending it.

<details class="q"><summary>Design a rate limiter for a public API: 1,000 requests per minute per API key, 50 API servers, low latency.</summary>

Token bucket per API key, capacity 1,000 (or a smaller burst like 200 if we don't want a full minute's worth at once), refill about 16.7 tokens/s. State in a Redis Cluster keyed by `rl:{apiKey}`, updated atomically by a Lua script (one round trip, ~1 ms). To cut latency and Redis load, each server keeps a local bucket that leases tokens from Redis in small batches (for example 20 at a time). Limits and plans live in config, cached locally. Responses carry `RateLimit-*` headers; over-limit returns 429 with `Retry-After`. If Redis is unavailable, fail open to a local per-instance limit of 1,000 ÷ 50 per key, with an alert. Edge WAF rules catch IP-level floods before they reach us. Metrics: rejections per key, Redis latency, and top keys by rate, to spot abuse.

</details>

<details class="q"><summary>A partner's API allows you 10 requests per second, and your burst of jobs keeps getting 429s from them. What do you do?</summary>

Put an outbound limiter in front of all calls to that partner: a shared token bucket (in Redis, since many workers call them) at slightly under 10/s. Route those calls through a queue so bursts wait instead of failing, with workers pulling at the allowed rate. Respect their `Retry-After` on 429, with exponential backoff and jitter. Batch requests if their API supports it, and cache responses where possible. Alert if the queue's age exceeds the business SLA.

</details>

## Traps
- Per-instance limits presented as global limits.
- Fixed windows without mentioning the boundary burst.
- Read-then-write counters in Redis without atomicity (race lets clients exceed the limit).
- Retrying 429s immediately, without backoff.
- Confusing rate limiting (per client) with load shedding (system-wide).
