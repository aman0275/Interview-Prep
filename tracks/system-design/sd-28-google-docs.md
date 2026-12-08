# Design Google Docs (real-time collaborative editing)
<!-- day: 14 | short: Google Docs -->

Many people type into the same document at once and everyone must end up with **the same text**, with edits appearing in tens of milliseconds, offline edits merging later, and a full version history. The heart of the answer is **OT or CRDTs** (introduced in the [data structures module](#sd-10-data-structures-scale)) plus a session architecture that keeps each document's editors talking to one place. **Patterns:** real-time updates, consistency for concurrent writes, stateful routing.

## 1. Requirements

**Functional**
- Create, open and edit rich-text documents; multiple users edit simultaneously.
- See collaborators' cursors and selections (presence).
- Comments anchored to text ranges, with replies and resolve.
- Version history: see and restore earlier versions; who changed what.
- Offline editing that syncs on reconnect.
- Sharing with view, comment or edit permissions.

**Non-functional**
- Local edits feel instant (applied optimistically on the client); remote edits appear within ~100–200 ms.
- **Convergence:** all replicas reach the same state, and each user's intent is preserved (my insertion doesn't land in the wrong place).
- Durability: no acknowledged edit is lost.
- Scale: hundreds of millions of documents, most idle; typically 1–10 concurrent editors per doc, up to ~100 on a popular one.

## 2. Estimates
- 50M concurrently open docs at peak, ~10% actively edited, an operation every ~300 ms per active typist → millions of small ops per second globally, but each doc's stream is small. The design challenge is **coordination per document**, not raw throughput.

## 3. API and protocol
```
GET  /docs/{id}                -> snapshot + revision number
WS   /docs/{id}/session        client ⇄ server:
     → {op, base_revision, client_id, client_seq}
     ← {ack, revision}            (my op applied)
     ← {op, revision, author}     (someone else's op)
     ← {presence: cursors}
POST /docs/{id}/comments       {anchor, text}
GET  /docs/{id}/versions
```

## 4. Data model
```
documents   doc_id | owner | title | latest_revision | snapshot_revision | acl
operations  doc_id | revision (monotonic) | author | op (insert/delete/format at position) | ts     -- append-only op log
snapshots   doc_id | revision | content (in object storage)
comments    comment_id | doc_id | anchor (stable position ids or range) | thread | resolved
```
The **op log is the source of truth**; snapshots every N ops make loading fast (load snapshot, then replay the ops after it).

## 5. High-level design

```flow
title: Collaborative editing architecture
c: Editors\n(browser, local OT/CRDT) [client]
lb: Gateway\nroute by doc_id [lb]
cs: Collaboration svc\n(one owner per doc)
ol: Op log\n(append-only) [db]
snap: Snapshot store [store]
pr: Presence\n(cursors, in memory) [cache]
cm: Comments svc
k: Doc events [queue]
w: Indexing, history,\nnotifications [worker]
c -> lb : WebSocket
lb -> cs : sticky by doc_id
cs -> ol : append op
cs -> pr
cs -> snap : every N ops
c -> cm
cs --> k
k --> w
```

**Responsibilities**
- **Gateway:** terminates WebSockets and routes every session for a document to the **same collaboration server** (consistent hashing on `doc_id`, or a lookup in a directory).
- **Collaboration service:** for each active document, holds the current state in memory, orders incoming operations, transforms them (OT), assigns revision numbers, persists them, and broadcasts them.
- **Op log:** durable, append-only, ordered per document.
- **Presence:** ephemeral cursor positions; not persisted.

## 6. Request flow

```seq
title: Two users type at the same time (OT)
participants: Alice, Collab server, Bob
note Alice..Bob: doc is "cat" at revision 10
Alice -> Collab server: insert "s" at 3 (base rev 10)
Bob -> Collab server: insert "h" at 1 (base rev 10)
Collab server -> Collab server: apply Alice: "cats" = rev 11
Collab server -> Collab server: transform Bob vs rev 11: still at 1
Collab server -> Collab server: apply Bob: "chats" = rev 12
Collab server --> Alice: ack 11; Bob's op = insert "h" at 1
Collab server --> Bob: Alice's op transformed = insert "s" at 4; ack 12
note Alice..Bob: both converge on "chats"
```

## 7. Deep dives

### Deep dive 1: why naive approaches fail
- **Locking** the document or paragraph kills real-time collaboration.
- **Last-writer-wins** on the whole document loses edits.
- **Sending raw positions** breaks: if Alice inserts at position 3 while Bob deletes position 1, Alice's position is wrong by the time it reaches Bob. Operations must be **transformed** against concurrent ones, or positions must be **stable identifiers**.

### Deep dive 2: Operational Transformation (OT)
- Each client sends ops tagged with the revision they were based on. The server has a **single total order** per document: it transforms each incoming op against all ops applied since its base revision, applies it, and broadcasts.
- Clients keep their own unacknowledged ops in a pending buffer and transform incoming remote ops against them, so local typing never waits for the server.
- Google Docs uses a central-server OT design (Jupiter-style): simple because the server is the single sequencer, which is why one owner per document matters.
- Rich text adds formatting ops and attribute ranges, but the principle is the same.

### Deep dive 3: CRDTs as the alternative
- Each character gets a unique, ordered identifier (for example a fractional position plus site ID); inserts and deletes commute, so replicas converge **without a central sequencer**, even peer to peer and offline.
- Costs: metadata per character (tombstones for deletes), more memory, garbage collection of tombstones. Modern libraries (Yjs, Automerge) have made them practical.

| | OT (central server) | CRDT |
|---|---|---|
| Ordering | Server sequences ops | No central order needed |
| Offline / P2P | Harder; long offline branches are costly to transform | Natural |
| Metadata | Small | Per-element IDs and tombstones |
| Used by | Google Docs | Figma-style tools (custom), Yjs/Automerge-based editors |

**Interview recommendation:** explain OT with a central server for a Google Docs clone (it matches the real product and the per-document owner architecture), and mention CRDTs as the choice when offline-first or peer-to-peer matters.

### Deep dive 4: one owner per document
- All editors of a document must reach the same collaboration server, so it can sequence ops in memory. Routing: consistent hashing on `doc_id`, or a **document directory** (doc → server) with leases.
- If the owner dies: a new server takes the lease, loads the latest snapshot plus the op log tail, and clients reconnect and resend their unacknowledged ops (deduplicated by `client_id + client_seq`).
- A very popular document (a company-wide doc with 1,000 viewers) separates **editors** (full session) from **viewers** (receive a broadcast fan-out stream, possibly from a separate tier).

### Deep dive 5: comments, history and offline
- **Comments** anchor to a range; as text changes, the anchor must move with it. Store anchors as stable positions transformed like any op (or CRDT IDs), and mark a comment "orphaned" if its text is deleted.
- **Version history:** named versions are snapshots plus the op range; "see changes" groups ops by author and time. Restoring creates new ops that set the content back, so history stays linear and auditable.
- **Offline:** the client queues ops locally (IndexedDB) with its base revision; on reconnect it sends them and the server transforms them against everything since. Long offline periods may need a merge view.

## 8. Failures and scaling
- **Hot documents:** cap concurrent editors (Google Docs does), put viewers on a read-only stream, and batch ops (coalesce keystrokes every 50–100 ms).
- **Persistence latency:** append ops to a durable log before acking; snapshots are asynchronous.
- **Large documents:** load sections lazily; snapshot frequently.
- **Monitoring:** op ack latency, transform errors and divergence checks (clients periodically send a checksum of their state), reconnect rate, owner failovers.

> **From your work** — Collaboration at your scale looked like governance rather than live typing: emission-factor changes go through **maker-checker approval with history tables and audit logs**, and an id-clash self-heal runs under a Postgres advisory lock and writes an audit entry. That's the same shape as Docs' version history (an append-only record of who changed what, with restore as a new change) and the same lesson as "one owner per document": serialise conflicting writers in one place instead of hoping they don't collide.

## Say it

> **30 seconds** — Clients edit locally and send operations over WebSocket with the revision they were based on. All sessions for a document route to one collaboration server, which orders operations, transforms each against concurrent ones (OT), appends them to a durable per-document op log, and broadcasts them. Snapshots every N ops make loading fast; presence is ephemeral; comments anchor to positions that move with edits. CRDTs are the alternative when offline or peer-to-peer matters.

> **2 minutes** — Concurrent edits can't be locked or last-writer-wins, and raw positions shift, so I use operational transformation with a central sequencer per document. The gateway routes every WebSocket for a doc to the same collaboration server using consistent hashing or a directory with leases. That server keeps the doc in memory, transforms each incoming op against ops since its base revision, assigns the next revision, appends it to the op log before acking, and broadcasts. Clients apply their own ops instantly and transform incoming ops against their pending buffer, so typing never waits. Loading is snapshot plus log tail. If the owner dies, another server takes the lease, rebuilds from snapshot and log, and clients resend unacknowledged ops, deduplicated by client sequence. Comments use anchors that are transformed like ops. History is snapshots plus op ranges; restore writes new ops. For offline-first or peer-to-peer, I'd use a CRDT like Yjs instead, accepting per-character metadata.

## Follow-up questions

<details class="q"><summary>Why must all editors of one document hit the same server?</summary>

OT needs a single total order of operations per document. If two servers each accepted ops for the same doc, they'd assign conflicting revision numbers and transform against different histories, and replicas would diverge. One owner per document makes sequencing a simple in-memory step. Scale comes from having millions of documents spread across many servers, not from splitting one document.
</details>

<details class="q"><summary>A user edits offline on a plane for 3 hours. What happens on reconnect?</summary>

The client sends its queued ops with the old base revision. The server transforms them against every op applied since (possibly thousands), then applies and broadcasts them. With OT this can be expensive and occasionally surprising for heavily overlapping edits, so long offline sessions may be presented as a merge or as suggestions. A CRDT handles this more naturally since ops commute.
</details>

<details class="q"><summary>How do you know replicas haven't silently diverged?</summary>

Clients periodically send a checksum (hash of document state at a revision); the server compares it with its own. A mismatch triggers a full resync from the server snapshot and logs a bug report with the op history, so transform bugs are caught rather than corrupting documents quietly.
</details>

## Traps

- Locking paragraphs.
- Last-writer-wins.
- Letting any server accept ops for any doc (no single sequencer).
- Acking before the op is durable.
- Forgetting that comments and cursors must move with the text.
