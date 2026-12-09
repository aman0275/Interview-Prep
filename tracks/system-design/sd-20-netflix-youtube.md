# Design Netflix and YouTube (video streaming)
<!-- day: 13 | short: Netflix and YouTube -->

Video streaming is the biggest bandwidth problem in system design. It comes in two flavours. **YouTube:** anyone uploads, there's a huge long tail of content nobody watches, and the upload-and-processing pipeline matters. **Netflix:** a curated catalogue, where delivery quality and cost matter most. Both share the same core: transcode once into many formats, cut into small segments, and stream adaptively through CDNs.

**Patterns:** large files · media streaming · long-running tasks · high reads.

## The story: why your video doesn't stutter on the train

You start an episode at home on Wi-Fi: crisp 4K. You leave for the station and switch to 4G: the picture gets slightly softer, but it never stops. In a tunnel it drops to blurry for a few seconds, then sharpens again. Nothing buffered.

That's not luck. The episode was prepared in advance as about a dozen versions at different qualities, each chopped into four-second pieces. Your player decides, **every four seconds**, which quality to fetch next based on how fast the last piece arrived. And the pieces come from a cache box a few miles away, often inside your internet provider's own building, not from a data centre across the world.

Those three ideas (many versions, small pieces, caches near you) are the whole design. The rest is making them efficient.

> **In the wild** — Netflix built **Open Connect**, its own CDN: cache appliances it gives to internet providers to install in their networks, filled overnight with the shows each region is predicted to watch tomorrow. During the evening peak, most Netflix bytes travel only a short distance inside your ISP. Netflix also pioneered **per-title encoding**: an animated show needs far fewer bits than an action film to look equally good, so each title gets its own quality ladder.

## Phase 1. Understand

### Features
- Upload videos (YouTube) or ingest studio masters (Netflix).
- Stream on any device with smooth playback; resume where you left off.
- Browse and search the catalogue; recommendations on the home page.
- View counts, likes (YouTube).

### Qualities
- Playback starts in **under 2 seconds**; rebuffering is rare.
- Adapts to network conditions, from a phone on 3G to a 4K TV.
- Enormous egress: cost efficiency is a core requirement, not an afterthought.
- Uploads processed within minutes (YouTube).

### Numbers
- YouTube-scale uploads: ~500 hours a minute → 720,000 hours a day. At ~1 GB an hour uploaded and ~2× after transcoding into many renditions: **~1.5 PB a day** of new storage.
- Viewing: 200M concurrent streams at peak × ~5 Mbps = **1,000 Tbps** of egress. Only a globally distributed CDN, including caches inside ISPs, can serve that.
- Metadata (titles, descriptions, counts) is small: terabytes, standard databases with caching.

**Conclusion:** "Viewing bandwidth dwarfs everything else. The design is about getting bytes close to users cheaply, and preparing them so the player can adapt."

## Phase 2. Shape: entities and API

```text
videos        video_id -> owner, title, description, status (UPLOADING|PROCESSING|READY|FAILED), duration, created_at
renditions    video_id, codec, resolution, bitrate -> manifest_key, segment_prefix
watch_state   (user_id, video_id) -> position_s, updated_at          (high write rate: KV store)
view_counts   video_id -> sharded counters / stream aggregates
object store  /raw/{video_id}/source.mp4 ; /vod/{video_id}/{rendition}/seg_00042.m4s ; manifest files
```

```http
POST /v1/videos {title, description} -> {video_id, upload_url (resumable)}
GET  /v1/videos/{id}                 -> metadata + manifest URL (signed)
GET  /v1/videos/{id}/manifest.m3u8   -> HLS/DASH manifest (served by CDN)
POST /v1/videos/{id}/progress {position_s}
GET  /v1/home                        -> rows of recommended titles
```

## Phase 3. Design: grow it

**Version 1:** store the uploaded MP4 and serve it from a web server. It breaks immediately: phones can't play some codecs, a 4K file can't stream over 3G, and one server can't push terabits.

**Version 2:** transcode into a **ladder** of renditions (240p to 4K) and serve files through a CDN. Better, but a viewer whose bandwidth drops mid-film is stuck with the wrong file.

**Version 3:** cut every rendition into **segments** listed in a **manifest**, so the player switches quality every few seconds. Transcode chunks **in parallel**. Add caches near users.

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

## Phase 4. Deepen

### Deep dive 1: the transcoding pipeline
Why transcode at all? Sources arrive in any codec and resolution; devices need specific codecs (H.264 everywhere; HEVC, VP9 or AV1 for efficiency) at several resolutions and bitrates: the **bitrate ladder**.

> **Bad** — **Transcode the whole file on one machine, one rendition after another.** A two-hour film times a dozen renditions takes many hours, and one crash restarts everything.

> **Good** — **One job per rendition, in parallel.** Faster, but each job still processes the full two hours, and a failure near the end loses that rendition's work.

> **Great** — **Split at keyframes into ~10-second chunks and transcode chunks in parallel** across many workers, then stitch. A workflow engine runs the DAG (validate → split → transcode per rendition → thumbnails → captions → package → DRM → publish), retries failed chunks individually, and is idempotent per chunk. A film finishes in minutes. Add **per-title encoding** to pick each title's ladder, and cost controls: transcode popular formats immediately, generate rare ones (4K for a video with 10 views) lazily or never, and run on spot instances because chunks are short and retryable.

### Deep dive 2: adaptive bitrate streaming (HLS/DASH)
- Each rendition is cut into **segments** of 2–6 seconds; a **manifest** lists renditions and segment URLs.
- The player measures throughput and buffer level and picks the rendition for the next segment: start low for a fast first frame, step up as the buffer fills, step down before it empties.
- Segments are ordinary HTTP files, so any CDN caches them; no special streaming servers.
- Shorter segments adapt and start faster but mean more requests and overhead.

> **Analogy** — A long road trip packed into small boxes instead of one huge crate. You can carry whichever size of box fits the car you have right now, and if the road narrows you switch to smaller boxes at the next stop.

### Deep dive 3: CDN strategy and cost

> **Bad** — **Serve from origin storage in one region.** Latency for distant users, and backbone bandwidth bills that dwarf everything else.

> **Good** — **A commercial CDN with an origin shield.** Popular content is cached at edges; the shield stops miss storms (a new episode release) reaching storage.

> **Great** — **Put caches where users are and fill them before they ask.** Netflix-style appliances inside ISPs, **pre-positioned** overnight from predicted demand, so peak-hour bytes barely leave the ISP. For YouTube's long tail, popular videos live at edges while the unpopular majority is served from regional caches, with **admission policies** so one-view videos don't evict popular ones. Efficient codecs (AV1 saves roughly 30% over H.264 at the same quality) and per-title encoding cut the bytes themselves.

### Deep dive 4: watch state, views and recommendations
- **Resume position:** the player sends progress every ~10 s; store it in a key-value store keyed by `(user_id, video_id)`, last write wins. Huge write rate, tiny records, eventual consistency is fine.
- **View counts:** stream view events to Kafka; dedupe (count a view once per user per session, after N seconds watched); aggregate in a stream job and update counters periodically; detect bots asynchronously, so counts can be revised.
- **Recommendations:** offline batch models produce candidate lists per user; online ranking personalises home page rows; results are cached per user. The home page is mostly precomputed.

### Deep dive 5: security and DRM
- Signed, short-lived manifest and segment URLs (or signed cookies) stop hotlinking.
- Paid content uses DRM (Widevine, FairPlay, PlayReady): segments are encrypted, and a licence server issues keys after checking the user's entitlement.

## Wrap-up: bottlenecks, failures and monitoring
- **Processing backlog:** queue depth drives transcoder autoscaling; priority for popular creators and premieres.
- **Release spikes** (a new season): pre-position content at edges, pre-warm caches, scale manifest and licence services.
- **CDN or region failure:** the manifest lists several CDN hostnames and clients fail over; multi-CDN for resilience.
- **Monitor:** startup time, rebuffer ratio, average bitrate, CDN hit ratio, transcoding queue age, error rates per device type.

> **Remember this** — Many renditions (a ladder), small segments, a manifest, and a player that picks quality every few seconds. Transcode chunks in parallel. Bytes come from caches near users, pre-filled for predictable demand. Egress cost is a requirement.

## Say it

> **30 seconds** — Uploads go to object storage with resumable uploads; a pipeline splits the video into chunks, transcodes them in parallel into a bitrate ladder, packages them as HLS or DASH segments with manifests, and marks the video ready. Players stream segments over plain HTTP from CDNs and switch bitrates segment by segment based on bandwidth. Cost and quality come from CDN placement, efficient codecs and per-title encoding.

> **2 minutes** — Viewing dominates: hundreds of terabits per second at peak, so the design is about getting bytes close to users. Content is transcoded once into many renditions, from 240p to 4K, in several codecs; chunks are processed in parallel by a workflow that retries per chunk, so a film takes minutes. Each rendition is cut into segments of a few seconds with a manifest; the player starts at a low bitrate for a fast first frame and adapts per segment from measured throughput and buffer level. Segments are cacheable files, served from CDN edges with an origin shield, and for Netflix from appliances inside ISPs filled overnight with predicted content. YouTube's long tail stays in regional caches. Metadata, resume positions and view counts are separate: positions in a key-value store with last write wins, views streamed through Kafka with dedupe and fraud filtering. DRM and signed URLs protect content.

## Practice

<details class="q"><summary>Playback starts slowly for users on mobile networks. What do you change?</summary>

Start with a lower-bitrate first segment and shorter segments for the first few seconds; cut manifest round trips (preload the manifest with the video page); use HTTP/3 (QUIC) to save handshake time and survive network switches; check that the CDN edge is actually close (routing); prefetch the first segment when the user opens the title page.
</details>

<details class="q"><summary>Transcoding costs are exploding. How do you cut them?</summary>

Transcode only the renditions most devices use immediately; generate high-resolution or rare codecs on demand when views justify it; use per-title encoding; run transcoders on spot capacity (chunks are idempotent and retryable); skip duplicates (content hashing detects re-uploads); delete unused renditions of very old, unwatched videos.
</details>

<details class="q"><summary>Why not stream video over WebSockets or a custom protocol?</summary>

Segmented HTTP streaming reuses the entire HTTP world: CDNs, caches, TLS, load balancers and the browser's native video stack. It's stateless and scales horizontally, and the adapting happens on the client. A custom protocol loses CDN caching. Low-latency live streaming uses special variants (LL-HLS, WebRTC), but on-demand video is best served as cacheable segments.
</details>

<details class="q"><summary>A hugely anticipated season drops at midnight worldwide. How do you prepare?</summary>

Pre-position every episode's popular renditions at edge and ISP caches days ahead (it's encrypted, so early placement is safe). Pre-warm the origin shield. Scale the metadata, entitlement and DRM licence services, which see a burst of "press play" at exactly midnight. Stagger nothing on the server side, but let clients add a little jitter to non-essential calls (artwork prefetch, recommendations refresh). Watch startup time and licence error rates live, with a manual switch to degrade non-essential features if needed.
</details>

<details class="q"><summary>How is live streaming different from on-demand?</summary>

There's no time to transcode in advance: the encoder produces segments in real time as the event happens, and the manifest keeps growing. Latency matters: normal HLS adds tens of seconds, so use shorter segments or low-latency variants (LL-HLS, chunked CMAF), or WebRTC for interactive use. Caching still works, but every viewer wants the same newest segment at the same moment, so origin shields and request coalescing at the CDN are critical. Per-title encoding and pre-positioning don't apply.
</details>

## Traps

- Streaming whole files instead of segments with adaptive bitrate.
- Transcoding sequentially on one machine.
- Ignoring egress cost and CDN placement.
- Storing resume positions in the relational metadata database at full write rate.
