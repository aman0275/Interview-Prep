# Design Google Docs (real-time collaborative editing)
<!-- day: 17 | short: Google Docs -->

Several people type into the same document at once, and everyone must end up with **exactly the same text**, with edits appearing in tens of milliseconds, offline edits merging later, and a complete version history. The heart of the answer is **OT or CRDTs** (met in [Data structures at scale](#sd-10-data-structures-scale)), plus a session architecture that sends all of a document's editors to one place.

**Patterns:** real-time updates · consistency for concurrent writes · stateful routing.

## The story: "cat" becomes "chats"

The document says `cat`. Alice puts her cursor at the end and types `s`: she means "insert at position 3". At the same instant, Bob puts his cursor after the `c` and types `h`: "insert at position 1".

Bob's edit reaches Alice first. Her screen applies it: `chat`. Then her own `s` at position 3 gives `chast`. Meanwhile Bob's screen applies Alice's `s` at position 3 *after* his `h`: `chast`... or maybe `chats`, depending on order. Two people, two screens, two different documents. Nobody locked anything and nobody did anything wrong.

The fix is to **adjust** each edit for the edits that happened concurrently: Bob's `h` was inserted before position 3, so Alice's insertion must shift to position 4. Then both screens say `chats`. That adjustment is **Operational Transformation**, and making it reliable is what this design is about.

> **In the wild** — Google Docs grew out of Writely, a startup Google acquired in 2006, and its real-time engine is built on operational transformation, an idea from research in the late 1980s and 1990s (including a Xerox PARC system called Jupiter that used a central server to order edits, the same approach Docs uses). Figma later explained that its multiplayer system borrowed ideas from CRDTs but kept a central server as the authority, because it didn't need peer-to-peer editing.

## Phase 1. Understand

### Features
- Create, open and edit rich-text documents; several users edit at once.
- See collaborators' cursors and selections (presence).
- Comments anchored to text ranges, with replies and resolve.
- Version history: see and restore earlier versions; who changed what.
- Offline editing that syncs on reconnect.
- Sharing with view, comment or edit permissions.

### Qualities
- Local edits feel instant (applied optimistically on the client); remote edits appear within ~100–200 ms.
- **Convergence:** every replica reaches the same state, and each user's **intent** is preserved (my insertion lands where I meant it).
- Durability: no acknowledged edit is lost.
- Scale: hundreds of millions of documents, mostly idle; typically 1–10 concurrent editors per document, up to ~100 on a popular one.

### Numbers
50M concurrently open documents at peak, ~10% actively edited, one operation every ~300 ms per active typist → millions of tiny operations a second globally, but each document's stream is small.

**Conclusion:** "Total throughput is easy. The challenge is **coordination per document**: ordering concurrent edits so everyone converges."

## Phase 2. Shape: entities and API

```text
documents   doc_id | owner | title | latest_revision | snapshot_revision | acl
operations  doc_id | revision (monotonic) | author | op (insert/delete/format at position) | ts     -- append-only op log
snapshots   doc_id | revision | content (in object storage)
comments    comment_id | doc_id | anchor (stable position ids or range) | thread | resolved
```

The **op log is the source of truth**; a snapshot every N ops makes loading fast (load the snapshot, replay the ops after it).

```text
GET  /docs/{id}                -> snapshot + revision number
WS   /docs/{id}/session        client ⇄ server:
     → {op, base_revision, client_id, client_seq}
     ← {ack, revision}            (my op applied)
     ← {op, revision, author}     (someone else's op)
     ← {presence: cursors}
POST /docs/{id}/comments       {anchor, text}
GET  /docs/{id}/versions
```

## Phase 3. Design: grow it

**Version 1:** save the whole document on every change; last save wins. Alice and Bob overwrite each other's work.

**Version 2:** send small **operations** ("insert `s` at 3") over a WebSocket and broadcast them. Edits merge, but the `cat` story shows positions go wrong under concurrency.

**Version 3:** one **collaboration server owns each document**, orders every operation, **transforms** it against concurrent ones, appends it to a durable log, then broadcasts:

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

- **Gateway:** terminates WebSockets and routes every session for a document to the **same collaboration server** (consistent hashing on `doc_id`, or a directory lookup).
- **Collaboration service:** holds each active document in memory, orders incoming operations, transforms them, assigns revision numbers, persists, and broadcasts.
- **Op log:** durable, append-only, ordered per document.
- **Presence:** ephemeral cursor positions; never persisted.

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

## Phase 4. Deepen

### Deep dive 1: how to merge concurrent edits

> **Bad** — **Lock** the document or paragraph while someone types (kills real-time collaboration), or **last-writer-wins** on the whole document (loses edits).

> **Good** — **Send operations with raw positions** and broadcast them. Edits merge, but concurrent operations shift each other's positions, so replicas diverge (the `cat` story).

> **Great** — **Transform operations against concurrent ones (OT)** with a central sequencer per document, or give every character a **stable identifier (CRDT)** so operations commute. Either way, every replica converges and intent is preserved.

### Deep dive 2: Operational Transformation (OT)
- Each client sends operations tagged with the revision they were based on. The server keeps **one total order** per document: it transforms each incoming op against all ops applied since its base revision, applies it, and broadcasts.
- Clients keep their own unacknowledged ops in a pending buffer and transform incoming remote ops against them, so local typing never waits for the server.
- Google Docs uses central-server OT (Jupiter-style): simple because the server is the single sequencer, which is why one owner per document matters.
- Rich text adds formatting ops and attribute ranges, but the principle is the same.

> **Analogy** — Two people giving directions over the phone to the same driver. "Take the third left" means something different if the other person's instruction already made the driver turn once. The server is the dispatcher who hears both and corrects the second instruction: "now it's the second left".

### Deep dive 3: CRDTs as the alternative
- Each character gets a unique, ordered identifier (for example a fractional position plus a site ID); inserts and deletes commute, so replicas converge **without a central sequencer**, even peer to peer and offline.
- Costs: metadata per character (tombstones for deletes), more memory, garbage collection of tombstones. Libraries such as Yjs and Automerge have made them practical.

| | OT (central server) | CRDT |
|---|---|---|
| Ordering | Server sequences ops | No central order needed |
| Offline / P2P | Harder; long offline branches are costly to transform | Natural |
| Metadata | Small | Per-element IDs and tombstones |
| Used by | Google Docs | Figma-style tools (custom), Yjs/Automerge-based editors |

**Recommendation to say:** OT with a central server for a Google Docs clone (it matches the real product and the one-owner-per-document architecture); CRDTs when offline-first or peer-to-peer matters.

### Deep dive 4: one owner per document
- All editors of a document must reach the same collaboration server so it can sequence ops in memory. Route with consistent hashing on `doc_id`, or a **document directory** (doc → server) with leases.
- **If the owner dies:** a new server takes the lease, loads the latest snapshot plus the op-log tail, and clients reconnect and resend their unacknowledged ops (deduplicated by `client_id + client_seq`).
- **A very popular document** (a company-wide doc with 1,000 viewers) separates **editors** (full session) from **viewers** (a broadcast stream, possibly from a separate tier).

### Deep dive 5: comments, history and offline
- **Comments** anchor to a range that must move as text changes: store anchors as stable positions transformed like any op (or CRDT IDs), and mark a comment "orphaned" if its text is deleted.
- **Version history:** named versions are snapshots plus an op range; "see changes" groups ops by author and time. **Restore creates new ops** that set the content back, so history stays linear and auditable.
- **Offline:** the client queues ops locally (IndexedDB) with its base revision; on reconnect it sends them and the server transforms them against everything since. Very long offline periods may need a merge view.

## Wrap-up: failures, scaling and monitoring
- **Hot documents:** cap concurrent editors (Google Docs does), put viewers on a read-only stream, and coalesce keystrokes every 50–100 ms.
- **Persistence:** append ops to a durable log **before** acking; snapshots are asynchronous.
- **Large documents:** load sections lazily; snapshot frequently.
- **Monitor:** op ack latency, transform errors and divergence checks (clients periodically send a checksum of their state), reconnect rate, owner failovers.

> **From your work** — Collaboration at your scale looked like governance rather than live typing: emission-factor changes go through **maker-checker approval with history tables and audit logs**, and an id-clash self-heal runs under a Postgres advisory lock and writes an audit entry. That's the same shape as Docs' version history (an append-only record of who changed what, with restore as a new change) and the same lesson as "one owner per document": serialise conflicting writers in one place instead of hoping they don't collide.

> **Remember this** — Operations, not whole documents. One collaboration server owns each document and is its sequencer. Transform each op against concurrent ones; append to the op log before acking; snapshot + log tail to load. Clients apply locally and transform against their pending buffer. CRDTs for offline-first or peer-to-peer.

## Say it

> **30 seconds** — Clients edit locally and send operations over WebSocket with the revision they were based on. All sessions for a document route to one collaboration server, which orders operations, transforms each against concurrent ones (OT), appends them to a durable per-document op log, and broadcasts them. Snapshots every N ops make loading fast; presence is ephemeral; comments anchor to positions that move with edits. CRDTs are the alternative when offline or peer-to-peer matters.

> **2 minutes** — Concurrent edits can't be locked or last-writer-wins, and raw positions shift, so I use operational transformation with a central sequencer per document. The gateway routes every WebSocket for a doc to the same collaboration server using consistent hashing or a directory with leases. That server keeps the doc in memory, transforms each incoming op against ops since its base revision, assigns the next revision, appends it to the op log before acking, and broadcasts. Clients apply their own ops instantly and transform incoming ops against their pending buffer, so typing never waits. Loading is snapshot plus log tail. If the owner dies, another server takes the lease, rebuilds from snapshot and log, and clients resend unacknowledged ops, deduplicated by client sequence. Comments use anchors that are transformed like ops. History is snapshots plus op ranges; restore writes new ops. For offline-first or peer-to-peer, I'd use a CRDT like Yjs instead, accepting per-character metadata.

## Practice

<details class="q"><summary>Why must all editors of one document hit the same server?</summary>

OT needs a single total order of operations per document. If two servers each accepted ops for the same doc, they'd assign conflicting revision numbers and transform against different histories, and replicas would diverge. One owner per document makes sequencing a simple in-memory step. Scale comes from spreading millions of documents across many servers, not from splitting one document.
</details>

<details class="q"><summary>A user edits offline on a plane for 3 hours. What happens on reconnect?</summary>

The client sends its queued ops with the old base revision. The server transforms them against every op applied since (possibly thousands), then applies and broadcasts them. With OT this can be expensive and occasionally surprising for heavily overlapping edits, so long offline sessions may be presented as a merge or as suggestions. A CRDT handles this more naturally since ops commute.
</details>

<details class="q"><summary>How do you know replicas haven't silently diverged?</summary>

Clients periodically send a checksum (a hash of the document state at a revision); the server compares it with its own. A mismatch triggers a full resync from the server snapshot and logs a bug report with the op history, so transform bugs are caught rather than quietly corrupting documents.
</details>

<details class="q"><summary>Walk through the "cat" example: Alice inserts "s" at 3, Bob inserts "h" at 1, both based on revision 10.</summary>

The server receives Alice's op first: nothing has happened since revision 10, so it applies it unchanged: `cats`, revision 11. Bob's op is also based on revision 10, so the server transforms it against Alice's op: Alice inserted at 3, which is after Bob's position 1, so Bob's op is unchanged: insert `h` at 1 → `chats`, revision 12. The server sends Bob's op to Alice as-is; she applies it to `cats` and gets `chats`. It sends Alice's op to Bob transformed against his: his `h` was inserted before position 3, so Alice's insert shifts to 4; Bob applies it to `chat` and gets `chats`. Both converge.
</details>

<details class="q"><summary>Why ack an operation only after it's in the durable log?</summary>

The ack tells the client "you can drop this op from your pending buffer". If the server acked first and then crashed before persisting, the op would exist nowhere: the client has forgotten it and the log never got it, so the user's typing silently disappears after the failover. Persist first, then ack; if the server crashes before acking, the client resends, and dedup by `client_id + client_seq` prevents it being applied twice.
</details>

## Traps

- Locking paragraphs.
- Last-writer-wins.
- Letting any server accept ops for any doc (no single sequencer).
- Acking before the op is durable.
- Forgetting that comments and cursors must move with the text.
