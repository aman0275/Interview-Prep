# Design Instagram (and a news feed)
<!-- day: 10 | short: Instagram and feeds -->

Instagram combines a media pipeline (upload, process, serve images and video) with the most-asked feed problem: how to build a personalised home timeline for hundreds of millions of users when some accounts have hundreds of millions of followers. The same feed design answers "design Twitter" and "design the Facebook news feed". **Patterns:** high reads, fan-out, hot keys, large files, media streaming.

## 1. Requirements

**Functional**
- Upload photos and short videos with a caption.
- Follow and unfollow users.
- Home feed: recent posts from accounts you follow (ranked), with infinite scroll.
- Like and comment; see counts.
- View a user's profile grid.

**Non-functional**
- Feed loads fast: **p99 < 300 ms** for the first page.
- Highly available; a feed that's a few seconds stale is fine (eventual consistency).
- Uploads must be durable; processing can take seconds.
- Read-heavy: feed reads vastly outnumber posts.

**Out of scope:** stories, reels recommendations, DMs, search (mention briefly).

## 2. Estimates
- 500M DAU; 100M posts/day → **~1,200 posts/s**, ~4,000/s peak.
- Feed reads: 500M × 10 opens/day = 5B → **~60k/s**, ~200k/s peak.
- Media: 100M × 2 MB (plus resized versions ~+30%) → **~260 TB/day**; metadata ~1 KB/post → 100 GB/day.
- Fan-out: average 200 followers → 100M × 200 = **20B feed inserts/day** (~230k/s) if we fan out on write to everyone.

## 3. API
```
POST /v1/media/upload-url            -> {upload_id, presigned_url}
POST /v1/posts {upload_ids[], caption}   Idempotency-Key  -> {post_id}
GET  /v1/feed?cursor=...&limit=20    -> {posts[], next_cursor}
POST /v1/users/{id}/follow           DELETE /v1/users/{id}/follow
POST /v1/posts/{id}/like             GET /v1/users/{id}/posts?cursor=
```

## 4. Data model
```
users        user_id -> name, avatar, follower_count, is_celebrity
follows      (follower_id, followee_id), indexed both ways   -> graph store / sharded table
posts        post_id (Snowflake, time-sortable) -> author_id, caption, media_keys[], created_at
user_posts   PK author_id, CK post_id DESC            (profile grid, celebrity pull)
feed_cache   user_id -> list of (post_id, author_id, score), last ~500 entries   (Redis)
likes        (post_id, user_id) unique;  like_count via sharded counters
media        object storage: original + resized renditions; served via CDN
```

## 5. High-level design

```flow
title: Instagram architecture
u: Mobile app [client]
cdn: CDN [lb]
gw: API gateway [lb]
up: Upload service
s3: Object storage [store]
mq: Media queue [queue]
mp: Media processors\nresize, transcode [worker]
ps: Post service
pdb: Posts DB [db]
k: Post events (Kafka) [queue]
fo: Fan-out workers [worker]
gs: Follow graph [db]
fc: Feed cache (Redis) [cache]
fs: Feed service\nmerge, rank, hydrate
u -> cdn : images, video
u -> gw : API
cdn --> s3 : origin
gw -> up : upload URL
up -> s3 : presign
s3 --> mq : object created
mq --> mp
mp -> s3 : renditions
gw -> ps : create post
ps -> pdb
ps --> k : PostCreated
k --> fo
fo -> gs : followers
fo -> fc : push post_id
gw -> fs : GET /feed
fs -> fc
fs -> pdb : hydrate posts
```

## 6. Request flows

```seq
title: Publishing a post
participants: App, Upload svc, Object storage, Post svc, Fan-out
App -> Upload svc: request upload URL
Upload svc --> App: presigned URL + upload_id
App -> Object storage: PUT photo (direct)
Object storage -> Upload svc: event: resize, strip EXIF
App -> Post svc: create post(upload_id, caption)
Post svc -> Post svc: store post, status READY
Post svc --> App: 201 post_id
Post svc -> Fan-out: PostCreated event
note Fan-out: push post_id into active followers' feeds
```

```seq
title: Loading the home feed
participants: App, Feed svc, Feed cache, Celebrity posts, Posts DB
App -> Feed svc: GET /feed?cursor
Feed svc -> Feed cache: precomputed post_ids
Feed svc -> Celebrity posts: recent posts of followed celebrities
Feed svc -> Feed svc: merge, rank, take 20
Feed svc -> Posts DB: hydrate (multi-get, cached)
Feed svc --> App: posts + CDN media URLs + next_cursor
```

## 7. Deep dives

### Deep dive 1: fan-out on write, on read, or hybrid
| | Fan-out on write (push) | Fan-out on read (pull) |
|---|---|---|
| How | When a user posts, insert the post ID into every follower's feed cache | When a user opens the feed, fetch recent posts from everyone they follow and merge |
| Read cost | One cache read: very fast | N queries (one per followee) and a merge: slow for users following many |
| Write cost | O(followers): a celebrity with 300M followers means 300M inserts | O(1) |
| Wasted work | Pushes to inactive users | None |
| Freshness | Delay while fan-out runs | Always fresh |

**Hybrid (what large systems do):**
- Normal users (say < 100k followers): **push** to followers' feed caches, but only to **active** followers (logged in within the last 30 days); inactive users get their feed rebuilt on demand.
- Celebrities: **don't fan out**. At read time, the feed service fetches recent posts from the few celebrities the user follows (from `user_posts`, heavily cached because everyone reads them) and merges them with the precomputed feed.
- This caps write amplification and keeps reads to one cache read plus a few cached celebrity lookups.

### Deep dive 2: ranking
- Candidate generation: the merged ~500 recent post IDs.
- Ranking: a model scores candidates by predicted engagement (affinity with the author, post age, engagement so far, media type), served by a ranking service with features from a feature store; fall back to reverse-chronological if ranking is slow (timeout + fallback keeps p99 low).
- Store the ranked page server-side keyed by a cursor so pagination is stable while scrolling.

### Deep dive 3: the media pipeline
- Direct uploads to object storage with presigned URLs (multipart for video).
- Storage event → queue → processors: validate, strip metadata (location privacy), generate renditions (e.g., 150 px, 640 px, 1080 px; video in multiple bitrates as HLS), compute a blurhash placeholder, run moderation models.
- The post becomes visible only when its renditions are ready (post status `PROCESSING → READY`).
- Serve via CDN with long cache TTLs (content-addressed keys never change); clients request the size they need.

### Deep dive 4: likes and counts at scale
- A like is a write to `likes (post_id, user_id)` with a unique constraint (idempotent) and an event.
- Counts: don't `COUNT(*)`. Increment **sharded counters** (e.g., 16 counter rows per post, summed on read and cached) or aggregate like events in a stream and update counts every few seconds. Viral posts get many shards.
- Display counts can be approximate and eventually consistent ("1.2M likes").

### Deep dive 5: the follow graph
- Store edges both ways (`followers_of(x)`, `following_of(x)`) in a sharded store (by user ID) or a graph service (Facebook's TAO is a cache over MySQL for exactly this).
- Fan-out workers page through followers in batches; follower lists for celebrities are huge, which is another reason not to push.
- On follow, backfill a few recent posts of the new followee into the follower's feed; on unfollow, filter at read time and clean lazily.

## 8. Bottlenecks, failures and scaling
- **Feed cache size:** 500M users × 500 IDs × 16 B ≈ 4 TB in Redis: shard by user ID; keep only active users; rebuild cold feeds on demand.
- **Fan-out backlog:** Kafka partitions by author; autoscale fan-out workers on lag; feeds are briefly stale, which is acceptable.
- **Hot posts:** cache hydrated post objects in multiple tiers; CDN for media.
- **Degradation:** if ranking fails, serve chronological; if the feed cache is cold, build from `user_posts` of top followees.
- **Monitoring:** feed p99, fan-out lag, cache hit ratio, media processing time, CDN hit ratio.

## Say it

> **30 seconds** — Media goes straight to object storage with presigned URLs and is processed asynchronously into renditions served from a CDN. The feed is hybrid fan-out: when a normal user posts, workers push the post ID into active followers' Redis feeds; celebrities' posts are pulled at read time and merged. The feed service merges, ranks with a fallback to chronological, hydrates posts from cache, and paginates with a cursor.

> **2 minutes** — Feed reads are around 200,000 a second at peak against a few thousand posts a second, so reads must be one cache lookup. On post creation, an event goes to Kafka; fan-out workers read the author's followers and push the post ID into each active follower's feed list in Redis, capped at a few hundred entries. That breaks for celebrities with hundreds of millions of followers, so accounts above a threshold aren't fanned out; at read time the feed service fetches their recent posts from a heavily cached per-author list and merges them in. Ranking scores the candidate set with engagement features, with a timeout and a chronological fallback. Likes are idempotent writes with sharded or stream-aggregated counters. Media uploads bypass our servers, trigger processing for renditions and moderation, and the post only becomes visible when ready. The feed cache is sharded by user and only holds active users; everything else rebuilds on demand.

## Follow-up questions

<details class="q"><summary>A celebrity with 200M followers posts. Walk through what happens.</summary>

The post service stores the post and emits an event. The fan-out worker sees the author is flagged as a celebrity and skips per-follower pushes (maybe pushes only to a small set of close friends or highly engaged followers). The post lands in the celebrity's `user_posts` list, which is cached widely because millions of feeds will read it. When followers open their feeds, the feed service fetches recent posts of the celebrities they follow and merges them with their precomputed feed. No 200M-insert storm, and the post is visible to everyone immediately.
</details>

<details class="q"><summary>A user follows 5,000 accounts. Does your design still work?</summary>

Yes with hybrid push: their feed is precomputed by fan-out from those accounts, so reading is still one cache read; only the celebrities among the 5,000 are merged at read time (cap the number of celebrity lookups, e.g., the 50 most-engaged, and cache them). Pure pull would require 5,000 lookups per feed load, which is why pull-only fails for heavy followers.
</details>

<details class="q"><summary>How do you avoid showing a post before its image is processed?</summary>

The post is created in `PROCESSING` state and is not fanned out until the media processor marks all renditions ready (emit `PostReady`, not `PostCreated`, to the fan-out pipeline). The uploader sees an optimistic local preview. If processing fails, the post moves to `FAILED` and the user is notified to retry.
</details>

## Traps

- Pure fan-out on write (celebrity problem) or pure fan-out on read (slow for heavy followers).
- Counting likes with `COUNT(*)` on every view.
- Serving images through application servers.
- Offset pagination for an infinite feed.
