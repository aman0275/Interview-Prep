# Design Dropbox / Google Drive (file storage and sync)
<!-- day: 15 | short: Dropbox / Drive -->

File sync sounds like "upload to S3", and that's the trap. The real design is about **splitting files into blocks**, **uploading only what changed**, keeping **metadata strongly consistent** while the bytes live in cheap object storage, and **syncing many devices** while handling conflicts.

**Patterns:** large blobs · separating metadata from data · real-time updates · consistency.

## The story: one slide in a 2 GB deck

Ravi is on a hotel Wi-Fi, editing a 2 GB sales deck with heavy videos. He fixes a typo on slide 4 and saves. If his sync app re-uploads the whole file, that's an hour of upload for one character, and if the Wi-Fi drops at 90%, he starts again. Meanwhile his colleague edits the same deck on her laptop. Whose version wins?

A good sync system uploads a few megabytes in seconds, resumes cleanly if the connection drops, tells his other devices within seconds, and if two people edited the same file, keeps **both** versions rather than silently throwing one away.

> **In the wild** — Dropbox's original insight was exactly this: split files into blocks, hash them, and upload only blocks the server doesn't already have. Dropbox started on Amazon S3 for the blocks and later moved most of its data to its own storage system (called Magic Pocket) once its scale made that cheaper, while keeping the same "metadata in a database, blocks in a blob store" split. It also rewrote its desktop sync engine from scratch years later because sync correctness, not storage, was the hardest part.

## Phase 1. Understand

### Features
- Upload, download, delete and rename files and folders, from web, desktop and mobile.
- Automatic sync across a user's devices; offline edits sync when back online.
- Share files and folders (view or edit); public links.
- Version history and restore; trash with recovery.

### Qualities
- **Never lose data** (11 nines of durability through object storage replication).
- Large files (up to 50 GB) with resumable uploads over unreliable networks.
- Changes visible on other devices within seconds.
- Bandwidth-efficient: editing 1 MB of a 2 GB file must not re-upload 2 GB.
- Read-after-write consistency for metadata: after an upload you see the new file.

### Numbers
- 500M users, 100M daily active, ~2 devices each.
- 1B file changes a day → **~12K writes a second**, ~40K at peak.
- Average file 1 MB; total storage in the tens of exabytes, which is why deduplication matters.
- Metadata: ~100B files × ~1 KB = **100 TB of metadata**: a sharded relational database.

**Conclusion:** "Two very different kinds of data: a huge volume of immutable bytes, and a smaller amount of metadata that must be strongly consistent. I'll store them separately."

## Phase 2. Shape: entities and API

```text
files        file_id | namespace_id | parent_id | name | is_folder | latest_version | deleted | updated_at
file_versions file_id | version | size | block_list [hash…] | author_device | created_at
blocks       hash (SHA-256) | storage_key | size | ref_count
namespaces   namespace_id | owner (user or shared folder)                     -- the shard key
journal      namespace_id | seq (monotonic) | file_id | op | version           -- per-namespace change log
acl          namespace_id or file_id | principal | role
```

- **Blocks are content-addressed:** a block's key is the hash of its content. Two uploads of the same block store it once (dedup), and blocks never change, so caching and replication are trivial.
- **Metadata is sharded by namespace** (a user's root or a shared folder), so a folder listing and its journal live on one shard.

```http
POST /files/uploads            {path, size, block_hashes[]}       -> {upload_id, missing_blocks[]}
PUT  <presigned URL per block>                                     (client → object storage directly)
POST /files/uploads/{id}/commit {base_version}                     -> {file_id, version} | 409 conflict
GET  /files/{id}?version=      -> metadata + block list (+ presigned download URLs)
GET  /changes?cursor=          -> changes since cursor (long-poll or WebSocket notification)
POST /shares {file_id, principal, role}
```

## Phase 3. Design: grow it

**Version 1:** upload the whole file through our API to S3; other devices poll every minute. Ravi waits an hour, restarts on every dropped connection, and his colleague's save silently overwrites his.

**Version 2:** **blocks + hashes**, uploaded **directly** to object storage with presigned URLs; only missing blocks are sent.

**Version 3:** a **metadata service** with versions and a **per-namespace journal**, a notification service that says "something changed", and **optimistic commits** that detect conflicts:

```flow
title: File sync architecture
d: Desktop / mobile\nclient (chunker) [client]
api: API / metadata svc
mdb: Metadata DB\n(sharded SQL) [db]
s3: Block store\n(S3) [store]
cdn: CDN downloads [store]
j: Change journal [queue]
n: Notification svc\n(WebSocket / long-poll)
w: Async workers\nthumbnails, search, AV [worker]
d -> api : list changes, commit
api -> mdb
d -> s3 : PUT blocks (presigned)
s3 -> cdn
api -> j : append change
j --> n
n --> d : "namespace changed"
j --> w
```

- **Client:** watches the local folder, splits files into blocks, hashes them, uploads missing blocks, commits metadata, applies remote changes.
- **Metadata service:** the source of truth for the tree, versions and permissions; strongly consistent (SQL transactions).
- **Block store:** object storage with immutable, content-addressed blocks.
- **Notification service:** tells online devices "namespace X changed"; devices then pull the journal from their cursor.

```seq
title: Uploading an edited file
participants: Client, Metadata svc, Block store, Other device
Client -> Client: chunk into 4 MB blocks, hash each
Client -> Metadata svc: upload intent: block hashes
Metadata svc --> Client: missing: blocks 7 and 12 only
Client -> Block store: PUT block 7, 12 (presigned)
Client -> Metadata svc: commit v5 (base v4)
Metadata svc -> Metadata svc: tx: version row + journal entry
Metadata svc --> Client: committed v5
Metadata svc --> Other device: namespace changed
Other device -> Metadata svc: GET /changes?cursor
Other device -> Block store: download blocks 7, 12
```

## Phase 4. Deepen

### Deep dive 1: chunking, dedup and delta sync

> **Bad** — **Upload whole files.** Every save re-sends everything; a dropped connection restarts from zero.

> **Good** — **Fixed 4 MB blocks with hashes.** The client sends the hash list; the server replies with the missing ones; only those upload. Editing slide 4 uploads a few MB, and a crash just means re-asking which blocks are missing. But inserting a single byte near the start shifts every block boundary, so every hash changes.

> **Great** — **Content-defined chunking.** Boundaries are chosen where a rolling hash of the content matches a pattern, so they move *with* the content and only blocks around the edit change. Add per-block compression for text-like content. Dedup across users saves storage but can leak information (uploading a hash proves a file exists elsewhere), so many providers dedup only per user or per organisation.

> **Analogy** — A book stored chapter by chapter. Fix a typo in chapter 4 and you reprint chapter 4, not the whole book. Content-defined chunking is like ending chapters at natural scene breaks rather than every 50 pages, so adding a paragraph early on doesn't renumber every chapter after it.

### Deep dive 2: separating metadata from blobs
- Blobs go **straight from the client to object storage with presigned URLs**; app servers never stream gigabytes and only handle small JSON.
- The **commit** is the moment of truth: one transaction writes the new `file_versions` row (with its block list), moves `files.latest_version`, and appends to the namespace journal. The commit checks all blocks exist first, so a version is never visible with missing pieces.
- Orphaned blocks (uploaded, never committed) are garbage-collected after a grace period by reference counting or mark-and-sweep.

### Deep dive 3: the sync protocol

> **Bad** — **Push full file contents to every device** when anything changes. Offline devices miss pushes, and a big change floods every laptop at once.

> **Good** — **Devices poll** `/changes` every so often. Simple and correct, but slow (minutes) and wasteful.

> **Great** — **Notify, then pull.** Each namespace has a monotonic journal; each device stores a **cursor** (last sequence applied). Online devices hold a WebSocket or long-poll and receive only a tiny "namespace changed" signal; they then call `GET /changes?cursor=…`, apply entries in order and download the blocks they need. Offline devices catch up from their cursor; if it's too old (the journal was compacted), they do a full resync by comparing trees. A missed notification is harmless, because the journal is the truth.

### Deep dive 4: conflicts (Ravi and his colleague)
- Commits are **optimistic**: the client says "this is v5, based on v4". If the server's latest is already v5 from another device, the commit gets a 409.
- Dropbox-style resolution: **keep both**. The losing edit is saved as "deck (conflicted copy from Ravi's laptop).pptx". Nobody's work silently disappears.
- Google Docs avoids file-level conflicts for its own documents with real-time collaborative editing ([Google Docs](#sd-28-google-docs)); for arbitrary binary files, conflicted copies are the safe answer.

### Deep dive 5: sharing and permissions
- Sharing a folder creates (or mounts) a shared namespace that appears in members' trees. The metadata service checks permissions on every request; presigned URLs are short-lived and scoped to one block.
- Public links are unguessable tokens mapped to a file and role, revocable and optionally expiring.

### Deep dive 6: large and resumable uploads
- Block-level upload is resumable by design: after a crash, ask again which blocks are missing.
- For a single large object outside block storage, use S3 multipart upload: parts upload in parallel, retry independently, then complete.

## Wrap-up: failures, scaling and monitoring
- **Metadata hot spot:** a company-wide shared folder lives on one shard; split very large namespaces, cache folder listings, and rate-limit runaway clients (sync loops).
- **Notification layer down:** devices fall back to periodic polling of `/changes`; correctness is unaffected because the journal is the truth.
- **Storage cost:** move old versions and rarely read blocks to infrequent-access or archive tiers; enforce version retention limits.
- **Monitor:** commit latency, 409 conflict rate, sync lag (journal head minus device cursors), upload failure rate by client version, orphan block bytes.

> **From your work** — Your platform handles file ingestion at real scale: about 89K file uploads with a 96.7% success rate, the largest at 267,408 records processed in 839 s, with SFTP drops processed as long-running jobs behind semaphores. Since the move from Azure Blob to S3, reads go through signed redirects, the same presigned-URL idea this design uses for blocks. At Hashedin you built a FileNet upload flow handling thousands of documents a week with file-type validation and failure handling. Both give you real answers for "how do you handle large or failed uploads?"

> **Remember this** — Blocks in object storage (content-addressed, immutable, uploaded directly); metadata in sharded SQL (versions, tree, journal). Upload only missing blocks; content-defined chunking. Notify, then pull from a cursor. Optimistic commits; conflicts become conflicted copies.

## Say it

> **30 seconds** — The client splits files into blocks, hashes them, and asks the metadata service which blocks are missing; it uploads only those, directly to S3 with presigned URLs, then commits a new version that references the block list. Metadata (tree, versions, permissions, and a per-namespace change journal) lives in a sharded SQL database for strong consistency. Other devices get a "namespace changed" notification and pull changes from their cursor. Concurrent edits are detected optimistically and saved as conflicted copies.

> **2 minutes** — I separate data from metadata. Blobs are immutable, content-addressed blocks in object storage, so they dedup for free and are trivially cacheable. Clients upload blocks directly with presigned URLs, so app servers never stream big files, and uploads are resumable because the client can always re-ask which blocks are missing. Content-defined chunking keeps edits small. The metadata service is the truth: a transaction writes the version row with its block list, moves the file's latest pointer, and appends to the namespace journal, after checking the client's base version, so a stale commit gets a 409 and becomes a conflicted copy. Sync is "notify, then pull": online devices get a tiny signal over WebSocket and fetch journal entries after their cursor; offline devices catch up the same way, and missed notifications are harmless. Sharing mounts a shared namespace with ACL checks on every call. Orphaned blocks are garbage-collected, and old versions move to cheaper storage tiers.

## Practice

<details class="q"><summary>Why not upload files through the API servers?</summary>

Streaming gigabytes through app servers wastes their bandwidth, memory and connections, couples API latency to upload speed, and makes scaling expensive. Presigned URLs let the client talk to object storage directly, which is built for this; the API only authorises and records metadata. You lose a little control, so validate after upload (check hashes and sizes at commit time).
</details>

<details class="q"><summary>Why content-defined chunking instead of fixed 4 MB blocks?</summary>

With fixed blocks, inserting one byte at the start of a file shifts every block boundary, so every hash changes and the whole file re-uploads. Content-defined chunking chooses boundaries where a rolling hash of the content matches a pattern, so boundaries move with the content and only the blocks around the edit change.
</details>

<details class="q"><summary>A user deletes a 10 GB folder by mistake. How do you support recovery and when do you actually free storage?</summary>

Deletion is a metadata operation: mark files deleted (trash) and append to the journal. Versions and blocks stay. Restore just clears the flag. After the retention period, a background job removes version rows; block reference counts drop, and blocks with zero references (after a grace period, to avoid racing a concurrent upload of the same block) are deleted from object storage.
</details>

<details class="q"><summary>A laptop has been offline for three months. What happens when it reconnects?</summary>

It asks for changes after its stored cursor. If the journal still holds entries that old, it applies them in order and downloads the needed blocks. If the journal has been compacted past its cursor, the server says "cursor too old", and the client does a full resync: it fetches the current tree, compares it with its local tree and local file hashes, downloads what's newer, uploads its own offline edits as commits based on the versions it last saw (which may produce conflicted copies), and then stores a fresh cursor.
</details>

<details class="q"><summary>How do you stop a buggy client from flooding the system with commits in a loop?</summary>

Rate-limit commits per device and per namespace, with a clear error the client backs off on. Detect no-op commits (the new block list equals the current version's) and ignore them. Monitor commits per device and alert on outliers; ship a server-side kill switch that tells a client version to stop syncing. Loops often come from two devices "fixing" each other's changes, so conflict handling must never generate a new change automatically.
</details>

## Traps

- Re-uploading whole files on every change.
- Streaming uploads through app servers.
- Pushing full file contents to every device instead of notify-then-pull.
- Last-writer-wins silently overwriting someone's edits.
- Deleting blocks that another file or version still references.
