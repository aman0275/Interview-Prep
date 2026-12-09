# Design Instagram (and a news feed)
<!-- day: 13 | short: Instagram and feeds -->

Instagram combines two classic problems. The first is a **media pipeline**: upload, process and serve photos and video. The second is the most-asked feed question: how do you build a personal home timeline for hundreds of millions of people when some accounts have hundreds of millions of followers? The same feed design answers "design Twitter" and "design the Facebook news feed", so this module pays off three times.

**Patterns:** high reads · fan-out · hot keys · large files · media streaming.

## The story: the celebrity problem

Imagine the simplest feed: when you post, we copy your post's ID into the feed of every one of your followers. Your 300 followers get 300 quick inserts. Opening the app is then one fast read of your own list. Lovely.

Then a pop star with 300 million followers posts a selfie. That's **300 million inserts** for one photo, and their fans are refreshing every few seconds waiting for it. The queue backs up for minutes, and every other user's posts are stuck behind it.

Reverse it: build each feed when the user opens the app, by fetching recent posts from everyone they follow. No celebrity storm, but someone who follows 5,000 accounts now triggers 5,000 lookups on every refresh.

Neither extreme works. The answer is a **hybrid**, and explaining *why* is the heart of this interview.

> **In the wild** — Twitter's engineers described this exact trade-off publicly: tweets from most accounts were pushed into followers' cached timelines (stored in Redis), while tweets from accounts with huge followings were merged in at read time. Instagram and Facebook use the same push/pull split.

## Phase 1. Understand

### Features
- Upload photos and short videos with a caption.
- Follow and unfollow users.
- Home feed: recent posts from accounts you follow (ranked), with infinite scroll.
- Like and comment; see counts.
- View a user's profile grid.
- **Out (say it):** stories, Reels recommendations, DMs, search (mention briefly).

### Qualities
- Feed loads fast: **p99 under 300 ms** for the first page.
- Highly available; a feed a few seconds stale is fine (eventual consistency).
- Uploads must be durable; processing can take seconds.
- Read-heavy: feed reads vastly outnumber posts.

### Numbers
- 500M DAU; 100M posts a day → **~1,200 posts a second**, ~4,000 at peak.
- Feed reads: 500M × 10 opens a day = 5B → **~60k a second**, ~200k at peak.
- Media: 100M × 2 MB (+~30% for resized versions) → **~260 TB a day**; metadata ~1 KB a post → 100 GB a day.
- Fan-out: average 200 followers → 100M × 200 = **20B feed inserts a day** (~230k a second) if we push to everyone.

**Conclusion:** "Reads outnumber writes by about 50 to 1, so a feed read must be one cache lookup. The danger is write amplification from fan-out, especially for celebrities."

## Phase 2. Shape: entities and API

```text
users        user_id -> name, avatar, follower_count, is_celebrity
follows      (follower_id, followee_id), indexed both ways   -> graph store / sharded table
posts        post_id (Snowflake, time-sortable) -> author_id, caption, media_keys[], created_at
user_posts   PK author_id, CK post_id DESC            (profile grid, celebrity pull)
feed_cache   user_id -> list of (post_id, author_id, score), last ~500 entries   (Redis)
likes        (post_id, user_id) unique;  like_count via sharded counters
media        object storage: original + resized renditions; served via CDN
```

```http
POST /v1/media/upload-url            -> {upload_id, presigned_url}
POST /v1/posts {upload_ids[], caption}   Idempotency-Key  -> {post_id}
GET  /v1/feed?cursor=...&limit=20    -> {posts[], next_cursor}
POST /v1/users/{id}/follow           DELETE /v1/users/{id}/follow
POST /v1/posts/{id}/like             GET /v1/users/{id}/posts?cursor=
```

## Phase 3. Design: grow it

**Version 1:** posts in a database; the feed is a query: "posts where author is in (people I follow), newest first, limit 20". It works for a small app and is exactly fan-out on read.

**What breaks first?** That query, at 200k feed loads a second with users following hundreds of people. **Fix:** precompute feeds into Redis lists (fan-out on write), with the hybrid rule for celebrities.

**What breaks next?** Photos passing through our app servers. **Fix:** presigned uploads straight to object storage, async processing into renditions, and a CDN for delivery.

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

## Phase 4. Deepen

### Deep dive 1: fan-out on write, on read, or hybrid

> **Bad** — **Pure fan-out on read.** Every feed load queries every followee and merges. Always fresh and writes are cheap, but heavy followers make reads slow, at the exact path that has to be fastest.

> **Good** — **Pure fan-out on write.** Each post is pushed into every follower's cached feed, so reads are one lookup. Until a celebrity posts: 300M inserts, a backlog for everyone, and lots of work wasted on inactive users.

> **Great** — **Hybrid.** Normal accounts (say under 100k followers) **push**, but only to **active** followers (seen in the last 30 days); inactive users get their feed rebuilt when they return. Celebrities **don't fan out**: at read time the feed service fetches recent posts from the few celebrities the user follows (from `user_posts`, cached heavily because everyone reads them) and merges them into the precomputed feed. Writes stay bounded; reads stay at one cache read plus a few cached lookups.

| | Fan-out on write (push) | Fan-out on read (pull) |
|---|---|---|
| How | Insert the post ID into every follower's feed cache | Fetch recent posts from every followee and merge |
| Read cost | One cache read: very fast | N lookups and a merge: slow for heavy followers |
| Write cost | O(followers): 300M inserts for a celebrity | O(1) |
| Wasted work | Pushes to inactive users | None |
| Freshness | Delay while fan-out runs | Always fresh |

> **Analogy** — Push is a newspaper delivered to every subscriber's door: fast to read, expensive to deliver. Pull is going to the newsstand yourself: no delivery cost, but slow if you want 5,000 papers. The hybrid delivers most papers, and you pick up the few celebrity editions at the stand on your way, because everyone's buying those and the stand keeps them at the front.

### Deep dive 2: ranking
- **Candidates:** the merged ~500 recent post IDs.
- **Ranking:** a model scores candidates by predicted engagement (affinity with the author, post age, engagement so far, media type), served by a ranking service using features from a feature store.
- **Protect the p99:** a timeout with a reverse-chronological fallback if ranking is slow.
- Store the ranked page server-side behind the cursor so pagination stays stable while you scroll.

### Deep dive 3: the media pipeline
- Direct uploads to object storage with presigned URLs (multipart for video).
- Storage event → queue → processors: validate, strip metadata (location privacy), generate renditions (for example 150, 640 and 1080 px; video in several bitrates as HLS), compute a blurred placeholder, run moderation models.
- The post becomes visible only when its renditions are ready (`PROCESSING → READY`).
- Serve via CDN with long TTLs (content-addressed keys never change); clients request the size they need.

### Deep dive 4: likes and counts at scale

> **Bad** — **`COUNT(*)` on every view.** A viral post with 5M likes is counted every time anyone scrolls past it.

> **Good** — **A counter column incremented per like.** Cheap to read, but a viral post's single row becomes a hot lock with thousands of increments a second.

> **Great** — **Sharded counters or stream aggregation.** Split the count over, say, 16 counter rows per post (summed on read and cached), with more shards for viral posts; or aggregate like events in a stream and update the displayed count every few seconds. The like itself is an idempotent insert into `likes (post_id, user_id)`. Display counts can be approximate ("1.2M likes").

### Deep dive 5: the follow graph
- Store edges both ways (`followers_of(x)`, `following_of(x)`) in a store sharded by user ID, or a graph service. Facebook's TAO is a cache over MySQL built for exactly this.
- Fan-out workers page through followers in batches; celebrity follower lists are huge, another reason not to push for them.
- **On follow,** backfill a few recent posts of the new followee into the follower's feed. **On unfollow,** filter at read time and clean up lazily.

## Wrap-up: bottlenecks, failures and monitoring
- **Feed cache size:** 500M users × 500 IDs × 16 B ≈ 4 TB in Redis: shard by user ID, keep only active users, rebuild cold feeds on demand.
- **Fan-out backlog:** Kafka partitioned by author; autoscale fan-out workers on lag; feeds a few seconds stale are acceptable.
- **Hot posts:** cache hydrated post objects in several tiers; CDN for media.
- **Degrade gracefully:** if ranking fails, serve chronological; if a feed cache is cold, build from the `user_posts` of top followees.
- **Monitor:** feed p99, fan-out lag, cache hit ratio, media processing time, CDN hit ratio.

> **Remember this** — Hybrid fan-out: push for normal accounts to active followers, pull for celebrities at read time. Feed = one Redis read + a few cached celebrity lists + rank (with chronological fallback). Media never touches app servers. Counts are sharded or aggregated, never `COUNT(*)`.

## Say it

> **30 seconds** — Media goes straight to object storage with presigned URLs and is processed asynchronously into renditions served from a CDN. The feed is hybrid fan-out: when a normal user posts, workers push the post ID into active followers' Redis feeds; celebrities' posts are pulled at read time and merged. The feed service merges, ranks with a fallback to chronological, hydrates posts from cache, and paginates with a cursor.

> **2 minutes** — Feed reads are around 200,000 a second at peak against a few thousand posts a second, so reads must be one cache lookup. On post creation, an event goes to Kafka; fan-out workers read the author's followers and push the post ID into each active follower's feed list in Redis, capped at a few hundred entries. That breaks for celebrities with hundreds of millions of followers, so accounts above a threshold aren't fanned out; at read time the feed service fetches their recent posts from a heavily cached per-author list and merges them in. Ranking scores the candidate set with engagement features, with a timeout and a chronological fallback. Likes are idempotent writes with sharded or stream-aggregated counters. Media uploads bypass our servers, trigger processing for renditions and moderation, and the post only becomes visible when ready. The feed cache is sharded by user and only holds active users; everything else rebuilds on demand.

## Practice

<details class="q"><summary>A celebrity with 200M followers posts. Walk through what happens.</summary>

The post service stores the post and emits an event. The fan-out worker sees the author is flagged as a celebrity and skips per-follower pushes (perhaps pushing only to a small set of close friends or highly engaged followers). The post lands in the celebrity's `user_posts` list, which is cached widely because millions of feeds will read it. When followers open their feeds, the feed service fetches recent posts of the celebrities they follow and merges them with their precomputed feed. No 200M-insert storm, and the post is visible to everyone immediately.
</details>

<details class="q"><summary>A user follows 5,000 accounts. Does your design still work?</summary>

Yes with hybrid push: their feed is precomputed by fan-out from those accounts, so reading is still one cache read; only the celebrities among the 5,000 are merged at read time (cap the number of celebrity lookups, for example the 50 most engaged, and cache them). Pure pull would need 5,000 lookups per feed load, which is why pull-only fails for heavy followers.
</details>

<details class="q"><summary>How do you avoid showing a post before its image is processed?</summary>

The post is created in `PROCESSING` state and is not fanned out until the media processor marks all renditions ready (emit `PostReady`, not `PostCreated`, to the fan-out pipeline). The uploader sees an optimistic local preview. If processing fails, the post moves to `FAILED` and the user is told to retry.
</details>

<details class="q"><summary>Where exactly would you draw the celebrity threshold, and what if someone crosses it?</summary>

Pick it from cost, not fame: the point where pushing one post costs more than the extra read-time lookups it saves, often somewhere around 100k–1M followers, tuned from data. Store an `is_celebrity` flag updated by a background job. When an account crosses the line, new posts simply stop being pushed and start being pulled; already-pushed posts stay in feeds. To avoid flapping around the threshold, use two thresholds (switch to pull above 1M, back to push below 800k).
</details>

<details class="q"><summary>Why paginate the feed with a cursor rather than page numbers?</summary>

New posts arrive at the top while you scroll. With `?page=3`, everything shifts down and you see duplicates or miss posts. A cursor (the last post's ID or score, or a server-side snapshot ID for a ranked page) says "continue after this one", so pages stay stable however many posts arrive. Offsets also get slower the deeper you go, because the database must skip all earlier rows.
</details>

## Traps

- Pure fan-out on write (celebrity problem) or pure fan-out on read (slow for heavy followers).
- Counting likes with `COUNT(*)` on every view.
- Serving images through application servers.
- Offset pagination for an infinite feed.
