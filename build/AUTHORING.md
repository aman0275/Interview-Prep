# Authoring guide

The site has four tracks. Each track is a folder of markdown modules; `python3 build/build.py` renders them all into `index.html`.

| Track | Folder | Grouping | Module id prefix |
|---|---|---|---|
| Backend and infrastructure (core) | `modules/` | weeks (fixed, do not edit content) | `00`–`26` |
| System design | `tracks/system-design/` | days | `sd-` |
| Java | `tracks/java/` | days | `java-` |
| AI and LLMs | `tracks/ai/` | days | `ai-` |

## Module file format (new tracks)

```
# Module title
<!-- day: 3 | short: Edge and traffic -->
```

- `day` puts the module under "Day N" in the track. Day titles live in `DAY_TITLES` in build.py.
- `short` is the station label on the route board.
- Same eight steps and callouts as the core track: **30 seconds**, **2 minutes**, **From your work**, **Trap**, **Rule of thumb**, **Analogy**.
- Scenarios: `<details class="q"><summary>Question</summary>` … `</details>`.

## Diagrams

Fenced code blocks with language `flow` or `seq` are drawn as SVG at build time (build/diagrams.mjs).

### flow (architecture)

```flow
title: URL shortener, read path
dir: LR
client: Browser [client]
lb: Load balancer [lb]
api: Redirect service
cache: Redis [cache]
db: Key-value store [db]
client -> lb : GET /abc123
lb -> api
api -> cache : lookup
api -> db : on miss
api --> kafka : click event
kafka: Kafka [queue]
```

- Node: `id: Label [kind] @rank`. Kinds: `client`, `svc` (default), `lb`, `db`, `cache`, `queue`, `store` (object storage), `ext` (third party), `worker`. `\n` breaks a label line. `@rank` forces a column.
- Edge: `a -> b : label` (sync), `a --> b : label` (async, dashed), `a <-> b` (both ways). `a -> b, c` fans out.
- Default layout is top to bottom (`dir: TB`); `dir: LR` lays out left to right (keep LR to 4–5 columns).

### seq (request flow)

```seq
title: Send a message
participants: Phone A, Chat server, Kafka, Chat server B, Phone B
Phone A -> Chat server: send(msg)
Chat server --> Phone A: ack (sent)
note Chat server: persist then fan out
== delivery ==
Chat server -> Kafka: publish
```

- `A -> B: text` solid, `A --> B: text` dashed (response/async), `A -> A: text` self call.
- `note A: text` or `note A..C: text`; `== text ==` is a section divider. Messages are numbered automatically.

## Status

| Module | Status |
|---|---|
| sd-01 … sd-29 | see build output |
