# Authoring guide

Every track is a folder under `tracks/` holding one `track.json` and one markdown file per module.
`npm run build` renders all of them into `index.html`.

| Track | Folder | Grouped by | Module ids |
|---|---|---|---|
| Backend and infrastructure | `tracks/backend-infra/` | week (set in `track.json`) | `00-start` … `26-…` |
| System design | `tracks/system-design/` | day | `sd-…` |
| Java | `tracks/java/` | day | `java-…` |
| Spring Boot | `tracks/spring-boot/` | day | `sb-…` |
| AI and LLMs | `tracks/ai/` | day | `ai-…` |
| Your experience | `tracks/experience/` | day | `exp-…` |

## Adding a module

1. Create `tracks/<track>/<id>.md`. The file name (without `.md`) is the module id and its URL (`#<id>`),
   and saved progress is keyed on it, so **never rename a published module**. Ids may not contain `--`.
2. Start it with:

   ```
   # Module title
   <!-- day: 3 | short: Edge and traffic -->
   ```

   `day` places it under that day (its title comes from `groups` in `track.json`); `short` is the short
   label used on "continue" links. Modules sort by file name within a track.
3. Run `npm run build` and fix anything it reports.

## Adding a track

Create `tracks/<new-track>/track.json` and at least one module:

```json
{
  "order": 6,
  "name": "Full track name",
  "tab": "Short name",
  "unit": "Day",
  "blurb": "One sentence on what the track covers.",
  "groups": { "1": "First day title", "2": "Second day title" }
}
```

`order` sets its place in the sidebar and on the overview. A track with no modules yet stays hidden.
(The backend track instead lists `group` and `short` per module under `"modules"`, because its files have
no `<!-- day -->` line.)

## Writing a module

- Headings: `##` for sections, `###` for subsections. They become the "On this page" list and section
  links (`#<module-id>--<heading-slug>`), so keep them short and stable.
- Callouts are blockquotes that start with a bold label. Each label gets its own colour and icon:

  | Label | Shown as |
  |---|---|
  | `> **30 seconds** — …`, `> **2 minutes** — …`, `> **Say it** — …` | spoken answer (blue) |
  | `> **From your work** — …` | your own story (amber) |
  | `> **Rule of thumb** — …` | default to reach for (green) |
  | `> **Analogy** — …` | picture that makes it stick (violet) |
  | `> **Trap** — …` | mistake to avoid (red) |
  | `> **In the wild** — …` | how a real company met the problem (teal) |
  | `> **Remember this** — …` | the few lines to keep after the module (slate) |
  | `> **Bad** — …`, `> **Good** — …`, `> **Great** — …` | a solution ladder, presented in that order |

  Any other blockquote is a neutral note. The labels are matched by their start, so
  `**30 seconds (queue)**` works too (see `CALLOUTS` in `build/markdown.mjs`).
  Only reuse "From your work" facts that are already in the knowledge base; never invent new ones.

## Module templates (system design)

Introduce one idea at a time, and always say *why it exists* before *how it works*.

- **Concept modules:** a situation or story first (what goes wrong without the idea) → the idea in plain
  words → an analogy → how it works → `In the wild` → `Rule of thumb` → `Remember this` → `Say it`
  (30 seconds and 2 minutes) → practice questions → traps.
- **Case studies** follow the interview's four phases: a short story of the product and the hard part →
  **Understand** (features in and out, qualities, numbers, a one-line conclusion) → **Shape** (entities and
  API) → **Design** (version 1, what breaks, the fix, then the diagram and request flows) → **Deepen**
  (each deep dive as Bad / Good / Great) → wrap-up (bottlenecks, failures, monitoring) → `Remember this`
  → `Say it` → practice → traps.
- Module ids are file names and key saved progress: to move a module to another day, change its
  `<!-- day -->` line, never its file name.
- Practice questions: `<details class="q"><summary>Question</summary>`, a blank line, the answer in
  markdown, a blank line, `</details>`. Backticks inside the summary become code.
- Code: always tag the fence with its language (`java`, `yaml`, `sql`, `json`, `hcl`, `bash`, …) so it
  is highlighted. Untagged fences stay plain, which suits ASCII sketches.
- `~` is a literal character ("~3 TB"); only `~~double tildes~~` strike text through.
- Tables are for comparisons; the first column is set in bold automatically.

## Diagrams

Fenced blocks tagged `flow` or `seq` are drawn as SVG at build time (`build/diagrams.mjs`), in the
site's colours and both themes. Text is measured with the real font (`build/font-metrics.mjs`), and edge
labels slide along their edge to avoid each other. The build warns about diagrams wider than 860px:
switch them to `dir: TB` or shorten labels.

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

- Node: `id: Label [kind] @rank`. Kinds: `client`, `svc` (default), `lb`, `db`, `cache`, `queue`,
  `store` (object storage), `ext` (third party), `worker`. `\n` breaks a label line. `@rank` forces a row
  (or a column with `dir: LR`).
- Edge: `a -> b : label` (sync), `a --> b : label` (async, dashed), `a <-> b` (both ways). `a -> b, c`
  fans out.
- Layout is top to bottom by default (`dir: TB`); `dir: LR` runs left to right (keep it to 4–5 columns).
  `order: fixed` keeps nodes in the order written.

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

- `A -> B: text` solid, `A --> B: text` dashed (response or async), `A -> A: text` self call.
- `note A: text` or `note A..C: text`; `== text ==` is a section divider. Messages are numbered.

## Changing the site itself

| Concern | File |
|---|---|
| Page shell, dialogs, fonts | `site/index.html` |
| Design tokens (colours, type, spacing) and all styles | `site/styles.css` (section 1 holds the tokens) |
| Helpers and icons | `site/js/util.js` |
| Data model and saved state (progress, settings, last position) | `site/js/store.js` |
| Search | `site/js/search.js` |
| HTML for each view | `site/js/views.js` |
| Routing, events, scroll tracking | `site/js/app.js` |

The scripts are joined in that order into one block, so later files can use earlier ones. Saved state
lives in `localStorage`: `sswe-progress-v1` (done modules, a JSON array of ids — keep this format),
`sswe-prefs-v1`, `sswe-last-v1` and `sswe-recent-v1`.
