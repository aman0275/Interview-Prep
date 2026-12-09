# Senior SWE Prep

A self-paced study site for senior software engineer interviews, in five tracks: backend and
infrastructure, system design, Java, Spring Boot, and AI and LLMs. Live at
https://aman0275.github.io/Interview-Prep/.

## Build

```bash
npm install      # once
npm run build    # writes index.html
```

Needs Node 18 or later. `index.html` is committed, because GitHub Pages serves it as is.

## Layout

```
tracks/<track>/          content: track.json + one markdown file per module
build/                   build tooling (Node)
  build.mjs              reads tracks/ and site/, writes index.html
  markdown.mjs           markdown → HTML: headings, callouts, code highlighting, tables
  diagrams.mjs           ```flow and ```seq blocks → SVG
  font-metrics.mjs       glyph widths used to size diagram text
site/                    the app shell, inlined into index.html by the build
  index.html             page shell, dialogs
  styles.css             design tokens and styles
  js/                    util → store → search → views → app
docs/AUTHORING.md        how to write modules, tracks and diagrams
index.html               build output (do not edit)
```

See [docs/AUTHORING.md](docs/AUTHORING.md) to add modules or tracks.
