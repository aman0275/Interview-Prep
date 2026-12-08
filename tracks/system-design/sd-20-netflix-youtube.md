# Design Netflix and YouTube (video streaming)
<!-- day: 10 | short: Netflix and YouTube -->

Video streaming is the biggest bandwidth problem in system design. Two flavours: **YouTube** (anyone uploads; a huge long tail of content; upload and processing pipeline matters) and **Netflix** (a curated catalogue; delivery quality and cost matter most). Both share the core: transcode once into many formats, cut into segments, and stream adaptively through CDNs. **Patterns:** large files, media streaming, long-running tasks, high reads.

## 1. Requirements

**Functional**
- Upload videos (YouTube) or ingest studio masters (Netflix).
- Stream on any device with smooth playback; resume where you left off.
- Browse and search the catalogue; recommendations on the home page.
- View counts, likes (YouTube).

**Non-functional**
- Playback starts in **< 2 s**; rebuffering is rare.
- Adapts to network conditions (mobile on 3G to 4K TV).
- Huge egress (Netflix is a large share of internet traffic at peak); cost efficiency is a core requirement.
- Uploads processed within minutes (YouTube).

## 2. Estimates
- YouTube-scale uploads: ~500 hours/minute → 720,000 hours/day. At ~1 GB/hour uploaded and ~2× after transcoding into many renditions: **~1.5 PB/day** new storage.
- Viewing: 200M concurrent streams at peak × ~5 Mbps average = **1,000 Tbps** egress. Only a globally distributed CDN (including caches inside ISPs) can serve this.
- Metadata (titles, descriptions, counts) is small: TBs, fits standard databases with caching.

## 3. API
```
POST /v1/videos {title, description} -> {video_id, upload_url (resumable)}
GET  /v1/videos/{id}                 -> metadata + manifest URL (signed)
GET  /v1/videos/{id}/manifest.m3u8   -> HLS/DASH manifest (served by CDN)
POST /v1/videos/{id}/progress {position_s}
GET  /v1/home                        -> rows of recommended titles
```

## 4. Data model
```
videos        video_id -> owner, title, description, status (UPLOADING|PROCESSING|READY|FAILED), duration, created_at
renditions    video_id, codec, resolution, bitrate -> manifest_key, segment_prefix
watch_state   (user_id, video_id) -> position_s, updated_at          (high write rate: KV store)
view_counts   video_id -> sharded counters / stream aggregates
object store  /raw/{video_id}/source.mp4 ; /vod/{video_id}/{rendition}/seg_00042.m4s ; manifest files
```

## 5. High-level design

```flow
title: Video platform architecture
cr: Creator [client]
up: Upload service\n(resumable)
raw: Raw storage [store]
q: Transcode queue [queue]
sp: Splitter [worker]
tc: Transcoders\n(parallel chunks) [worker]
pk: Packager\nHLS / DASH, DRM [worker]
vod: Encoded storage [store]
cdn: CDN + ISP caches [lb]
v: Viewer [client]
meta: Metadata service
mdb: Metadata DB [db]
cr -> up
up -> raw
raw --> q : uploaded
q --> sp
sp --> tc : chunks
tc --> pk
pk -> vod
pk -> meta : READY
meta -> mdb
v -> meta : video info
v -> cdn : manifest + segments
cdn --> vod : miss
```

## 6. Request flows

```seq
title: Upload and processing (YouTube)
participants: Creator, Upload svc, Storage, Pipeline, Metadata
Creator -> Upload svc: create video
Upload svc --> Creator: resumable upload URL
Creator -> Storage: upload chunks (resume on failure)
Storage -> Pipeline: uploaded event
Pipeline -> Pipeline: split, transcode in parallel
Pipeline -> Storage: write segments + manifests
Pipeline -> Metadata: status READY
Metadata --> Creator: notify: video published
```

```seq
title: Playback with adaptive bitrate
participants: Player, Metadata, CDN edge, Origin
Player -> Metadata: GET video (auth, entitlement)
Metadata --> Player: signed manifest URL
Player -> CDN edge: GET master manifest
CDN edge --> Player: list of renditions
Player -> CDN edge: GET 480p segment 1 (fast start)
note Player: bandwidth good: switch up
Player -> CDN edge: GET 1080p segment 2
CDN edge -> Origin: miss (rare for popular titles)
Origin --> CDN edge: segment
CDN edge --> Player: segment 2
```

## 7. Deep dives

### Deep dive 1: transcoding pipeline
- **Why transcode:** source files come in any codec and resolution; devices need specific codecs (H.264 everywhere, HEVC/VP9/AV1 for efficiency) at multiple resolutions and bitrates (a **bitrate ladder**: 240p to 4K).
- **Parallelise:** split the source into chunks at keyframes (e.g., 10-second chunks), transcode chunks in parallel across many workers, then stitch. A 2-hour film finishes in minutes instead of hours.
- **DAG of tasks:** validate → split → transcode per rendition → thumbnails → captions → package → DRM encrypt → publish. A workflow engine tracks progress, retries failed chunks, and is idempotent per chunk.
- **Per-title encoding** (Netflix): analyse each title's complexity and choose its bitrate ladder (cartoons need fewer bits than action films), saving bandwidth at the same quality.
- **Cost control:** transcode popular formats immediately; generate rare ones (4K for a video with 10 views) lazily or never; use spot instances for transcoding (chunks are short and retryable).

### Deep dive 2: adaptive bitrate streaming (HLS/DASH)
- Each rendition is cut into **segments** of 2–6 seconds; a **manifest** lists renditions and segment URLs.
- The player measures throughput and buffer level and picks the rendition for the next segment: start low for a fast first frame, step up as the buffer fills, step down before it empties.
- Segments are plain HTTP files, so any CDN caches them; no special streaming servers needed.
- Shorter segments = faster adaptation and startup, more requests and overhead.

### Deep dive 3: CDN strategy and cost
- **Netflix Open Connect:** Netflix places its own cache appliances inside ISPs and at exchange points, and **pre-positions** content overnight based on predicted demand, so most bytes never cross the internet backbone.
- **YouTube's long tail:** popular videos are cached at edges; unpopular ones are served from regional caches or origin. Cache admission policies avoid filling edges with one-hit wonders.
- **Origin shield** layers protect storage from miss storms (a new episode release).
- Egress is the dominant cost: codec efficiency (AV1 saves ~30% over H.264 at the same quality), per-title encoding, and caching near users directly reduce it.

### Deep dive 4: watch state, views and recommendations
- **Resume position:** the player sends progress every ~10 s; store in a KV store keyed by `(user_id, video_id)`, last write wins. Very high write rate, tiny records, eventual consistency fine.
- **View counts:** stream view events to Kafka; dedupe (count a view once per user per session, after N seconds watched), aggregate in a stream job, update counters periodically; detect fraud (bots) asynchronously, so counts can be revised.
- **Recommendations:** offline batch models generate candidate lists per user; online ranking personalises home page rows; results cached per user. The home page is mostly precomputed.

### Deep dive 5: security and DRM
- Signed, short-lived manifest/segment URLs (or signed cookies) prevent hotlinking.
- Paid content uses DRM (Widevine, FairPlay, PlayReady): segments are encrypted; licences are issued by a licence server after entitlement checks.

## 8. Bottlenecks, failures and scaling
- **Processing backlog:** queue depth drives transcoder autoscaling; priority for popular creators or premieres.
- **Release spikes** (a new season): pre-position content at edges, pre-warm caches, scale manifest/licence services.
- **CDN or region failure:** clients get several CDN hostnames in the manifest and fail over; multi-CDN for resilience.
- **Monitoring:** startup time, rebuffer ratio, average bitrate, CDN hit ratio, transcoding queue age, error rates per device type.

## Say it

> **30 seconds** — Uploads go to object storage with resumable uploads; a pipeline splits the video into chunks, transcodes them in parallel into a bitrate ladder, packages them as HLS or DASH segments with manifests, and marks the video ready. Players stream segments over plain HTTP from CDNs and switch bitrates segment by segment based on bandwidth. Cost and quality come from CDN placement, efficient codecs and per-title encoding.

> **2 minutes** — Viewing dominates: hundreds of terabits per second at peak, so the design is about getting bytes close to users. Content is transcoded once into many renditions, from 240p to 4K, in several codecs; chunks are processed in parallel by a workflow that retries per chunk, so a film takes minutes. Each rendition is cut into a few seconds per segment with a manifest; the player starts at a low bitrate for a fast first frame and adapts per segment from measured throughput and buffer level. Segments are cacheable files, served from CDN edges, with an origin shield, and for Netflix from appliances inside ISPs filled overnight with predicted content. YouTube's long tail stays in regional caches. Metadata, resume positions and view counts are separate: positions in a key-value store with last write wins, views streamed through Kafka with dedupe and fraud filtering. DRM and signed URLs protect content.

## Follow-up questions

<details class="q"><summary>Playback starts slowly for users on mobile networks. What do you change?</summary>

Start with a lower-bitrate first segment and shorter segments for the first few seconds; reduce manifest round trips (preload the manifest with the video page); use HTTP/3 (QUIC) to cut handshake time and handle network switches; make sure the CDN edge is close (check routing); prefetch the first segment when the user hovers or opens the title page.
</details>

<details class="q"><summary>Transcoding costs are exploding. How do you cut them?</summary>

Transcode only the renditions most devices use immediately; generate high-resolution or rare codecs on demand when views justify it; use per-title encoding; run transcoders on spot capacity (chunks are idempotent and retryable); stop re-transcoding duplicates (content hashing detects re-uploads); delete unused renditions of very old, unwatched videos.
</details>

<details class="q"><summary>Why not stream video over WebSockets or a custom protocol?</summary>

Segmented HTTP streaming uses the entire existing HTTP infrastructure: CDNs, caches, TLS, load balancers, and the browser's native video stack. It's stateless and horizontally scalable, and adaptivity happens on the client. Custom protocols lose CDN caching. Low-latency live streaming uses special variants (LL-HLS, WebRTC), but on-demand video is best served as cacheable segments.
</details>

## Traps

- Streaming whole files instead of segments with adaptive bitrate.
- Transcoding sequentially on one machine.
- Ignoring egress cost and CDN placement.
- Storing resume positions in the relational metadata database at full write rate.
