# Design Dropbox / Google Drive (file storage and sync)
<!-- day: 12 | short: Dropbox / Drive -->

File sync looks like "upload to S3", but the real design is about **splitting files into blocks**, **uploading only what changed**, keeping **metadata strongly consistent** while blobs live in cheap object storage, and **syncing many devices** with conflict handling. **Patterns:** large blobs, metadata vs data separation, real-time updates, consistency.

## 1. Requirements

**Functional**
- Upload, download, delete and rename files and folders, from web, desktop and mobile.
- Automatic sync across a user's devices; offline edits sync when back online.
- Share files and folders with other users (view or edit); public links.
- Version history; restore old versions; trash with recovery.

**Non-functional**
- **Never lose data** (durability 11 nines via object storage replication).
- Large files (up to 50 GB) with resumable uploads over unreliable networks.
- Sync latency: changes visible on other devices within seconds.
- Bandwidth efficiency: editing 1 MB of a 2 GB file must not re-upload 2 GB.
- Read-after-write consistency for metadata: after an upload you must see the new file.

## 2. Estimates
- 500M users, 100M daily active; each has ~2 devices.
- 1B file changes/day → ~12K writes/s average, ~40K peak.
- Average file 1 MB; total storage ~10s of exabytes, which is why deduplication matters.
- Metadata: ~100 B files × ~1 KB row = 100 TB of metadata: sharded relational DB.

## 3. API
```
POST /files/uploads            {path, size, block_hashes[]}       -> {upload_id, missing_blocks[]}
PUT  <presigned URL per block>                                     (client → object storage directly)
POST /files/uploads/{id}/commit {base_version}                     -> {file_id, version} | 409 conflict
GET  /files/{id}?version=      -> metadata + block list (+ presigned download URLs)
GET  /changes?cursor=          -> changes since cursor (long-poll or WebSocket notification)
POST /shares {file_id, principal, role}
```

## 4. Data model
```
files        file_id | namespace_id | parent_id | name | is_folder | latest_version | deleted | updated_at
file_versions file_id | version | size | block_list [hash…] | author_device | created_at
blocks       hash (SHA-256) | storage_key | size | ref_count
namespaces   namespace_id | owner (user or shared folder)                     -- the shard key
journal      namespace_id | seq (monotonic) | file_id | op | version           -- per-namespace change log
acl          namespace_id or file_id | principal | role
```
- **Block storage is content-addressed:** the block key is the hash of its content. Two users uploading the same block store it once (dedup), and a block is immutable, so caching and replication are trivial.
- **Metadata is sharded by namespace** (a user's root or a shared folder), so a folder listing and its journal live on one shard.

## 5. High-level design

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

**Responsibilities**
- **Client:** watches the local folder, splits files into blocks, hashes them, uploads missing blocks directly to object storage, commits metadata, and applies remote changes.
- **Metadata service:** the source of truth for the namespace tree, versions and permissions. Strongly consistent (SQL transactions).
- **Block store:** object storage holding immutable, content-addressed blocks.
- **Notification service:** tells online devices "namespace X changed"; devices then pull the journal from their cursor.

## 6. Request flow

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

## 7. Deep dives

### Deep dive 1: chunking, dedup and delta sync
- Files are split into blocks (fixed 4 MB, or **content-defined chunking** with a rolling hash so inserting a byte near the start doesn't shift every block boundary).
- The client sends the list of block hashes; the server answers which ones it doesn't have. Only missing blocks are uploaded. Editing a slide in a 2 GB deck uploads a few MB.
- Dedup works across users too (same installer, same video) but raises privacy concerns (proving a file exists by uploading its hash); many providers dedup per user or per organisation only.
- Compression per block before upload for text-like content.

### Deep dive 2: separating metadata from blobs
- Blobs go **directly from client to object storage using presigned URLs**, so app servers never stream gigabytes. The metadata service only handles small JSON.
- The commit is the moment of truth: a transaction writes the new `file_versions` row (with its block list), updates `files.latest_version`, and appends to the namespace journal. A version only becomes visible once all its blocks exist (the commit checks this).
- Orphaned blocks (uploaded but never committed) are garbage-collected after a grace period by a reference-counting or mark-and-sweep job.

### Deep dive 3: sync protocol
- Each namespace has a monotonic journal. A device stores a **cursor** (the last sequence number it applied) per namespace.
- Online devices hold a WebSocket or long-poll; the server sends a tiny "namespace changed" signal (not the data). The device calls `GET /changes?cursor=…` and applies entries in order, downloading needed blocks.
- Offline devices catch up from their cursor when they reconnect; if the cursor is too old (journal compacted), they do a full resync by comparing trees.
- This "notify, then pull" design keeps the push layer simple and makes missed notifications harmless.

### Deep dive 4: conflicts
- Commits are **optimistic**: the client says "this is v5 based on v4". If the server's latest is already v5 from another device, the commit is rejected with 409.
- Dropbox-style resolution: keep both. The losing edit is saved as "report (conflicted copy from laptop).docx". No silent overwrites.
- Google Docs avoids file-level conflicts for its native documents with real-time collaborative editing (see the Google Docs module); for arbitrary binary files, conflicted copies are the safe answer.

### Deep dive 5: sharing and permissions
- Sharing a folder creates (or mounts) a shared namespace; members' trees reference it. Permission checks happen in the metadata service on every request, and presigned URLs are short-lived and scoped to one block.
- Public links are unguessable tokens mapped to a file and role, revocable, optionally expiring.

### Deep dive 6: large and resumable uploads
- Block-level upload is already resumable: after a crash the client re-asks which blocks are missing.
- For a single large object outside block storage, use S3 multipart upload: parts uploaded in parallel and retried independently, then completed.

## 8. Failures and scaling
- **Metadata hot spot:** a huge shared folder used by a whole company lives on one shard; split very large namespaces, cache folder listings, and rate-limit pathological clients (sync loops).
- **Notification layer down:** devices fall back to periodic polling of `/changes`; correctness is unaffected because the journal is the truth.
- **Storage cost:** tier old versions and rarely accessed blocks to infrequent-access or archive classes; enforce version retention limits.
- **Monitoring:** commit latency, 409 conflict rate, sync lag (journal head minus device cursors), upload failure rate by client version, orphan block bytes.

> **From your work** — Your platform handles file ingestion at real scale: about 89K file uploads with a 96.7% success rate, the largest at 267,408 records processed in 839 s, with SFTP drops processed as long-running jobs behind semaphores. Since the move from Azure Blob to S3, reads go through signed redirects, the same presigned-URL idea this design uses for blocks. At Hashedin you built a FileNet upload flow handling thousands of documents a week with file-type validation and failure handling. Both give you real answers for "how do you handle large or failed uploads?"

## Say it

> **30 seconds** — The client splits files into blocks, hashes them, and asks the metadata service which blocks are missing; it uploads only those, directly to S3 with presigned URLs, then commits a new version that references the block list. Metadata (tree, versions, permissions, and a per-namespace change journal) lives in a sharded SQL database for strong consistency. Other devices get a "namespace changed" notification and pull changes from their cursor. Concurrent edits are detected optimistically and saved as conflicted copies.

> **2 minutes** — I separate data from metadata. Blobs are immutable, content-addressed blocks in object storage, so they dedup for free and are trivially cacheable. Clients upload blocks directly with presigned URLs, so app servers never stream big files, and uploads are resumable because the client can always re-ask which blocks are missing. Content-defined chunking keeps edits small. The metadata service is the truth: a transaction writes the version row with its block list, moves the file's latest pointer, and appends to the namespace journal, after checking the client's base version, so a stale commit gets a 409 and becomes a conflicted copy. Sync is "notify, then pull": online devices get a tiny signal over WebSocket and fetch journal entries after their cursor; offline devices catch up the same way, and missed notifications are harmless. Sharing mounts a shared namespace with ACL checks on every call. Orphaned blocks are garbage-collected, and old versions move to cheaper storage tiers.

## Follow-up questions

<details class="q"><summary>Why not upload files through the API servers?</summary>

Streaming gigabytes through app servers wastes their bandwidth, memory and connections, couples API latency to upload speed, and makes scaling expensive. Presigned URLs let the client talk to object storage directly, which is built for this; the API only authorises and records metadata. You lose a little control (validate after upload, e.g. by checking hashes and sizes at commit time).
</details>

<details class="q"><summary>Why content-defined chunking instead of fixed 4 MB blocks?</summary>

With fixed blocks, inserting one byte at the start of a file shifts every block boundary, so every hash changes and the whole file re-uploads. Content-defined chunking chooses boundaries where a rolling hash of the content matches a pattern, so boundaries move with the content and only the blocks around the edit change.
</details>

<details class="q"><summary>A user deletes a 10 GB folder by mistake. How do you support recovery and when do you actually free storage?</summary>

Deletion is a metadata operation: mark files deleted (trash) and append to the journal. Versions and blocks stay. Restore just clears the flag. After the retention period, a background job removes version rows; block reference counts drop, and blocks with zero references (after a grace period, to avoid racing a concurrent upload of the same block) are deleted from object storage.
</details>

## Traps

- Re-uploading whole files on every change.
- Streaming uploads through app servers.
- Pushing full file contents to every device instead of notify-then-pull.
- Last-writer-wins silently overwriting someone's edits.
- Deleting blocks that another file or version still references.
