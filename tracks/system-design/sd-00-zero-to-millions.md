# From one server to millions of users
<!-- day: 1 | short: One server to millions -->

Start here. This module tells one story: a small app that grows from a laptop demo to millions of users. Each time it grows, something breaks, and we add exactly one new piece to fix it. By the end you'll have met almost every box you'll ever draw in a system design interview, and you'll know **why each one exists**, which is what interviewers actually test.

There's nothing to memorise today. Read it like a story. The later modules go deeper into each piece.

> **Analogy** — Think of a restaurant. On day one, the owner cooks, serves and takes payments alone. As it gets busier they hire waiters, then more cooks, then add a prep kitchen, a takeaway counter, and finally open branches in other cities. Nobody designs the chain on day one. Each change answers a specific pain. Software systems grow the same way.

## The app

Meet **Shelfie**, a made-up app where people post photos of their bookshelves and follow friends to see their shelves in a feed. It's simple on purpose: users, posts, photos, follows, a feed. Every big product (Instagram, Twitter, Pinterest) is a richer version of the same shape.

We'll grow Shelfie through eight stages. For each stage you'll see:
- **The pain**: what the users or the team noticed.
- **Why it happened**: the underlying cause.
- **The fix**: the new piece we add.
- **What it costs**: every fix brings a new problem. Saying this out loud is the single most "senior" habit in an interview.

## Stage 1. One server does everything (a few hundred users)

Shelfie launches on one cloud machine. The web app, the database and the uploaded photos all live on it. A user types `shelfie.app`, DNS turns that name into the server's IP address, the browser sends an HTTP request, and the server answers.

```flow
title: Stage 1: everything on one machine
dir: LR
user: Phone / browser [client]
dns: DNS [ext]
box: One server\napp + database + photos
user -> dns : where is shelfie.app?
user -> box : HTTPS requests
```

**Why this is right at the start:** it's cheap, simple and fast to change. One machine can comfortably serve a few hundred requests a second for a small app. Building anything bigger now would slow the team down for users who don't exist yet.

> **Rule of thumb** — Always begin your interview design with the simplest thing that works, in one sentence: "At small scale this is one app server and one Postgres database." Then grow it. Interviewers want to see that you know *when* complexity is earned.

**What it costs:** everything shares one machine's CPU, memory and disk, and if it dies, the whole product is gone.

## Stage 2. Separate the database (thousands of users)

**The pain:** a popular post makes the site slow for everyone. Worse, a deploy that restarted the machine took the database down with it.

**Why it happened:** the web app and the database fight over the same CPU and memory. The app wants CPU to render pages; the database wants memory to cache data. They also have different lifecycles: you deploy app code ten times a day, but you want the database to stay up for months.

**The fix:** move the database to its own machine (or a managed service like Amazon RDS). Now each tier can be sized and restarted on its own.

**What it costs:** a network hop between app and database (around half a millisecond inside one data centre). Small, but it's the first time "the network" enters the story.

> **Remember this** — Separating tiers is the first move because they **scale differently**: app servers scale by adding copies, databases scale by careful replication and partitioning.

## Stage 3. Many app servers behind a load balancer (tens of thousands)

**The pain:** at peak hours the app server's CPU sits at 100% and requests time out. A bigger machine helped for a month, then it hit the limit again.

**Why it happened:** making one machine bigger is called **vertical scaling**. It's simple but it has a ceiling (the biggest machine you can buy) and a cliff (that one machine is still a single point of failure).

**The fix:** **horizontal scaling**. Run several identical app servers and put a **load balancer** in front. Users talk to the load balancer's address; it spreads requests across healthy servers and stops sending traffic to any that fail a health check.

```flow
title: Stage 3: identical app servers behind a load balancer
dir: LR
user: Users [client]
lb: Load balancer [lb]
app1: App server 1
app2: App server 2
app3: App server 3
db: Database [db]
user -> lb : HTTPS
lb -> app1, app2, app3
app1 -> db
app2 -> db
app3 -> db
```

**The catch: servers must be stateless.** Shelfie kept login sessions in each server's memory. With three servers, a user logged in on server 1 is a stranger to server 2, so they get logged out at random. The fix is to move session data out of the servers, into a shared store (Redis) or into a signed token the client carries (a JWT). Now any server can handle any request, and you can add or remove servers freely.

> **Analogy** — Stateless servers are like bank tellers. Any teller can serve you, because your account lives in the bank's central system, not in one teller's notebook.

> **In the wild** — This is exactly why "stateless services" appear in nearly every architecture talk. Autoscaling groups on AWS and Deployments on Kubernetes both assume any copy can be killed or added at any moment, which only works if state lives somewhere else.

**What it costs:** a new component (the load balancer) that must itself be highly available. Cloud load balancers handle that for you, which is why you'll usually just draw one box.

## Stage 4. Read replicas (hundreds of thousands)

**The pain:** app servers are fine now, but the database is at 90% CPU. Looking closer, 95% of queries are reads: loading feeds, profiles and posts. Writes (new posts, follows) are a small slice.

**Why it happened:** we can copy app servers freely, but there's still one database doing all the work. Most apps are **read-heavy**: people scroll far more than they post.

**The fix:** add **read replicas**. The main database (the *primary*) takes all writes and streams every change to one or more replicas. Reads go to the replicas, writes go to the primary.

```flow
title: Stage 4: writes to the primary, reads from replicas
dir: LR
app: App servers
primary: Primary DB [db]
r1: Replica 1 [db]
r2: Replica 2 [db]
app -> primary : writes
app -> r1, r2 : reads
primary --> r1 : replication
primary --> r2 : replication
```

**What it costs: replication lag.** Copying changes takes time, usually milliseconds but sometimes seconds under load. A user posts a photo, the page reloads from a replica that hasn't caught up, and their new post is missing. They think the upload failed and post it again.

The common fix is **read-your-own-writes**: for a few seconds after a user writes, send *that user's* reads to the primary (or to a replica known to have caught up). Everyone else can see the post a moment later and never notices.

> **Remember this** — The moment you add a copy of data, you've chosen between **always fresh** and **always fast**. That trade-off has a name, consistency, and it shows up in every module from here on.

## Stage 5. A cache in front of the database (a million users)

**The pain:** feeds are slow (400 ms) even with replicas. The same popular shelves are loaded thousands of times a minute, and each load runs the same expensive query.

**Why it happened:** databases store data on disk and do real work per query (parsing, planning, joining). Reading from memory is roughly a thousand times faster than a random disk read. We're paying the slow price for data that rarely changes.

**The fix:** a **cache**, an in-memory key-value store such as Redis or Memcached. The usual pattern is **cache-aside**:

1. The app checks the cache for `post:123`.
2. Hit: return it in about a millisecond.
3. Miss: read from the database, put the result in the cache with an expiry time (a TTL), return it.

```seq
title: Cache-aside read
participants: App, Cache, Database
App -> Cache: GET post:123
Cache --> App: miss
App -> Database: SELECT ... WHERE id = 123
Database --> App: row
App -> Cache: SET post:123 (TTL 10 min)
note App..Cache: the next read is a hit, about 1 ms
```

> **Analogy** — A cache is the stack of popular books by the library's front desk. Most people want the same few titles, so keeping them close saves a trip into the stacks. When a new edition comes out, the stale copies at the desk must be swapped, which is the hard part.

**What it costs:** two copies of the truth again. When a user edits a post, you must delete (invalidate) the cached copy or readers see the old version until the TTL runs out. There's also the **thundering herd**: a popular key expires and a thousand requests miss at once and all hit the database. Later modules cover the fixes (request coalescing, staggered TTLs).

> **In the wild** — Facebook published a well-known paper on running Memcached at enormous scale. Much of it is about exactly these problems: keeping caches consistent and stopping a stampede of misses from flattening the databases behind them.

## Stage 6. A CDN for photos and static files

**The pain:** users in Australia say Shelfie is painfully slow, while users near the US data centre are happy. Your bandwidth bill is also climbing fast, mostly from serving photos.

**Why it happened:** distance. A request from Sydney to Virginia crosses the planet; light in fibre takes around 100+ ms for the round trip, and a page with 40 photos makes many round trips. Meanwhile, app servers are wasting their time streaming large image files.

**The fix:** two changes.
1. Move photos out of the servers into **object storage** (like Amazon S3), which is cheap, durable and effectively unlimited.
2. Put a **CDN** (content delivery network, like CloudFront or Cloudflare) in front. A CDN has servers in hundreds of cities. The first Sydney user to request a photo makes the CDN fetch it from S3; every Sydney user after that gets it from a server a few kilometres away.

```flow
title: Stage 6: photos come from the edge, the API stays central
dir: LR
user: Users worldwide [client]
cdn: CDN edge servers [lb]
s3: Object storage [store]
lb: Load balancer [lb]
app: App servers
user -> cdn : photos, JS, CSS
cdn --> s3 : on miss
user -> lb : API calls
lb -> app
```

> **In the wild** — Netflix built its own CDN, Open Connect, and places its servers inside internet providers' networks, so most of a film travels only a short distance to your screen. Same idea, taken to its extreme.

**What it costs:** cache invalidation again (use new file names, like `photo_123_v2.jpg`, instead of trying to purge old ones), and a new vendor in the critical path.

## Stage 7. Queues for slow work

**The pain:** uploading a photo takes eight seconds, because the request handler resizes it into four sizes, runs a moderation check and sends notifications to followers before answering. When the notification provider has a bad day, uploads start failing.

**Why it happened:** the request is doing work that the user doesn't need to wait for. Every slow or flaky step on the request path makes the whole request slow and flaky.

**The fix:** a **message queue** (SQS, RabbitMQ, Kafka). The upload handler saves the photo, puts a message like `PhotoUploaded{id: 123}` on a queue, and answers "done" in 200 ms. Separate **workers** read the queue and do the resizing, moderation and notifications at their own pace.

```flow
title: Stage 7: answer fast, do slow work in the background
dir: TB
user: User [client]
app: Upload service
s3: Object storage [store]
q: Queue [queue]
w: Workers [worker]
notify: Notification provider [ext]
user -> app : upload photo
app -> s3 : save original
app --> q : PhotoUploaded
q --> w
w -> s3 : write resized copies
w -> notify : tell followers
```

> **Analogy** — A queue is the ticket rail in a restaurant kitchen. The waiter clips the order and goes back to the customers; cooks pick tickets up as they're free. A rush makes the rail longer, but nobody at the tables is kept waiting at the counter.

What a queue gives you:
- **Speed:** the user waits only for the part they need.
- **Resilience:** if the notification provider is down, messages wait in the queue and get retried. Nothing is lost.
- **Smoothing:** a burst of 10,000 uploads becomes a longer queue, not 10,000 overloaded servers. Workers can be scaled on queue length.

**What it costs:** the work is now **eventually** done, not done when the request returns. Messages can be delivered twice, so workers must be **idempotent** (doing the same job twice gives the same result). And you need to watch queue depth, because a growing queue is an outage in slow motion.

> **From your work** — This is the shape of the event pipelines you ran: work goes onto Kafka or SQS, consumers scale with lag (you used KEDA for this), and back-pressure protects the database during spikes. When an interviewer asks "how would you handle a 10× spike?", this stage is your story.

## Stage 8. Splitting the database (many millions)

**The pain:** reads are handled by replicas and caches, but the **write** load and the **data size** have outgrown even the biggest primary database. Writes queue up, and some tables are now billions of rows.

**Why it happened:** replicas copy *all* the data and still send every write to one primary. They help reads, not writes.

**The fix:** **sharding** (also called horizontal partitioning). Split the data across several independent databases, each holding a slice. A **shard key** decides where each row lives. For Shelfie, sharding posts by `user_id` keeps each user's posts together on one shard:

| `user_id` | `hash(user_id) % 4` | Lives on |
|---|---|---|
| 1001 | 1 | Shard 1 |
| 1002 | 2 | Shard 2 |
| 1003 | 3 | Shard 3 |
| 1004 | 0 | Shard 0 |

Each shard has its own primary and replicas, so the write capacity grows with the number of shards.

**What it costs:** a lot, which is why it comes last.
- Queries that span users ("most liked posts today") now hit every shard.
- Joins and transactions across shards are hard.
- A **hot shard** appears when one key is enormously popular (a celebrity's account).
- Adding shards later means moving data. Techniques like consistent hashing reduce how much moves.

> **In the wild** — Instagram described sharding its Postgres data into thousands of logical shards mapped onto fewer physical servers, so they could move logical shards between machines as they grew instead of re-splitting data. They also designed IDs that carry the shard number inside them, so any ID tells you where its data lives.

> **Rule of thumb** — Don't shard in an interview until your numbers say one primary can't keep up. Say the number: "At 50k writes a second, one Postgres primary won't keep up, so I'll shard by user_id." That sentence alone signals seniority.

## Stage 9. Beyond: more regions, more services, more visibility

The remaining moves come up in senior interviews, briefly:
- **Multiple regions:** run the stack in two or more geographic regions, for lower latency and to survive a whole region failing. The hard part is data: which region owns which writes, and how they sync.
- **Splitting into services:** when one codebase has fifty engineers tripping over each other, split it along business lines (users, posts, feed, notifications). This is about **teams** as much as technology, and it adds network calls, partial failures and harder debugging.
- **Observability:** logs, metrics and traces, so when something is slow you can find out where. At this size you can't fix what you can't see.

Here's Shelfie after all of that:

```flow
title: Shelfie at millions of users
dir: TB
user: Users [client]
cdn: CDN [lb]
s3: Object storage [store]
lb: Load balancer [lb]
app: Stateless app servers
cache: Cache cluster [cache]
db: Sharded databases\nprimaries + replicas [db]
q: Queue [queue]
w: Workers [worker]
user -> cdn : photos, static files
cdn --> s3 : on miss
user -> lb : API
lb -> app
app -> cache : read first
app -> db : on miss, and writes
app --> q : events
q --> w
w -> s3
```

## The whole story on one page

| Stage | Pain | Fix | New problem it creates |
|---|---|---|---|
| 1 | None yet | One server | Single point of failure |
| 2 | App and DB fight for resources | Separate database | Network hop |
| 3 | App CPU maxed out | Load balancer + stateless app servers | Sessions must move out |
| 4 | Database overloaded by reads | Read replicas | Replication lag, stale reads |
| 5 | Repeated expensive reads | Cache | Invalidation, stampedes |
| 6 | Far-away users slow, bandwidth costly | Object storage + CDN | Purging stale files |
| 7 | Slow, fragile requests | Queue + workers | Eventual completion, duplicates |
| 8 | Writes and data outgrow one DB | Sharding | Cross-shard queries, hot keys |
| 9 | Region failure, team size, debugging | Multi-region, services, observability | Data sync, partial failures |

> **Remember this** — Every box in a design is the answer to a pain. If you can say the pain, the fix and the new problem for each box you draw, you understand the system, and you don't need to memorise anything.

## How this becomes your interview answer

The story above *is* the most important move in a system design interview. When you draw your high-level design:

1. **Start at stage 1 in a sentence.** "At small scale this is a client, one app server and a database."
2. **Use the requirements to say what breaks first.** "We expect 100:1 reads to writes and 50,000 reads a second at peak, so the database breaks first on reads."
3. **Add only the fix for that pain, and name its cost.** "I'll add a cache in front with cache-aside. The cost is staleness; for a feed, a few seconds is fine."
4. **Repeat until the numbers are met.** Then go deep on the hardest piece.

That pattern (simple → what breaks → fix → its cost) works for any question, and it shows the interviewer you're designing from reasons, not from a memorised diagram.

> **30 seconds** — I'd start simple: one stateless app tier behind a load balancer, and one relational database. Then I let the numbers tell me what breaks first. If it's read-heavy, I add a cache and read replicas, and accept a little staleness. Static files and media go to object storage behind a CDN. Slow work like resizing or notifications goes on a queue for background workers. I only shard the database when the write rate or data size outgrows one primary, because sharding makes cross-user queries and transactions much harder.

> **2 minutes** — I think about scaling as a series of pains and fixes. At first, one app server and one database are enough, and anything more is wasted effort. The first thing to go is usually the single app server, so I make the app stateless, keeping sessions in Redis or a token, and run several copies behind a load balancer. That gives both capacity and failover. Next the database struggles, usually under reads, so I add read replicas and a cache-aside layer in front. Both are copies of the data, so I have to decide how stale a read can be; for things like a user's own just-posted content, I route their reads to the primary for a few seconds. Media goes to object storage and a CDN so it's served close to users and off my servers. Anything the user doesn't need to wait for, like thumbnails or notifications, goes through a queue to workers, which also absorbs spikes and survives a slow third party; those workers have to be idempotent because messages can arrive twice. Only when writes or data size outgrow one primary do I shard, choosing a shard key that keeps the common queries on one shard and watching for hot keys. Every step solves one problem and introduces another, and I'd name that cost each time.

## Practice

Try answering out loud before opening each one.

<details class="q"><summary>Your app runs on one server and gets slow every evening. Your teammate says "let's move to microservices". What do you say?</summary>

Start with the cause, not the cure. "Slow" in the evening suggests the machine is running out of CPU or memory, or the database is struggling. Check which. If the app CPU is maxed, the cheap fixes are a bigger machine (vertical scaling) or, better, making the app stateless and running two or three copies behind a load balancer. If the database is the bottleneck, look at slow queries and indexes first, then a cache or read replicas. Microservices solve a **team** problem (many people changing one codebase) and add network calls and partial failures. They don't make a slow evening faster.
</details>

<details class="q"><summary>After adding read replicas, users complain that their new posts "disappear" for a second after posting. Why, and how do you fix it?</summary>

Replication lag. The write went to the primary; the page reload read from a replica that hadn't received it yet. The standard fix is **read-your-own-writes**: for a short window after a user writes (say 5–10 seconds), send that user's reads to the primary, or track the replication position of their last write and only read from a replica that has caught up. Other users can keep reading from replicas; a short delay for them is invisible.
</details>

<details class="q"><summary>Why must app servers be stateless before you can put them behind a load balancer?</summary>

Because the load balancer may send each request from the same user to a different server. If a server keeps the user's session in its own memory, the next server doesn't recognise them. Making servers stateless means moving that data to a shared store (Redis) or a signed token on the client. Then any server can serve any request, and you can add, remove or replace servers freely, which is what autoscaling and rolling deploys need. (Sticky sessions are a workaround, but they break when a server dies and they unbalance load.)
</details>

<details class="q"><summary>The interviewer asks: "Why not just shard the database from day one, so you never have to migrate?"</summary>

Because sharding has real ongoing costs: cross-shard queries, no easy joins or multi-row transactions across shards, harder schema changes, hot shards and rebalancing. Paying those costs for years before you need the capacity slows the team down. A single well-indexed primary with replicas and a cache handles a very large load. A good middle ground is to **design for sharding without doing it**: pick IDs and access patterns that would shard cleanly by, say, `user_id`, so the later move is mechanical.
</details>

<details class="q"><summary>Uploads are slow because the server resizes images and notifies followers before replying. What changes, and what new problems do you take on?</summary>

Store the original, publish an event to a queue, and reply immediately. Workers do the resizing and notifications. New problems: the work finishes later (the UI should show a "processing" state or a low-res placeholder), messages may be delivered more than once (make workers idempotent, for example by writing resized files to deterministic names so repeating the work is harmless), failed jobs need retries and a dead-letter queue, and you must monitor queue depth so a stuck consumer is noticed.
</details>

<details class="q"><summary>Name each box you'd add to a growing web app, and the new problem each one creates.</summary>

Separate database (a network hop). Load balancer with stateless servers (sessions must move out; the balancer must be highly available). Read replicas (replication lag, stale reads). Cache (invalidation, stampedes on expiry). Object storage and CDN (purging stale files, a vendor in the path). Queue and workers (eventual completion, duplicate delivery, monitoring backlog). Sharding (cross-shard queries, hot keys, rebalancing). Multi-region (data sync and conflict handling). Microservices (network failures, distributed debugging).
</details>

## Traps

- **Drawing the final architecture first.** It looks like memorisation. Grow it from the simple version and justify each step.
- **Adding a box without its cost.** "Add a cache" is a junior answer; "add a cache, accept a few seconds of staleness, and invalidate on edit" is a senior one.
- **Sharding too early.** Show you know the cheaper fixes (indexes, replicas, caching) come first.
- **Forgetting statelessness.** Horizontal scaling only works once state lives outside the servers.
