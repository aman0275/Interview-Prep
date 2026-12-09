// Build the study site: tracks/*/ (markdown + track.json) + site/ (shell, styles, scripts) → index.html
//
//   npm install        once
//   npm run build      every time content or site/ changes
//
// Output is one self-contained index.html (GitHub Pages and the claude.ai artifact both serve it as is).
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderModule } from './markdown.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TRACKS_DIR = join(ROOT, 'tracks');
const SITE_DIR = join(ROOT, 'site');
const SCRIPTS = ['util.js', 'store.js', 'search.js', 'views.js', 'app.js'];   // concatenated in this order
const WORDS_PER_MIN = 200;
const MAX_DIAGRAM_WIDTH = 860;

const read = p => readFileSync(p, 'utf8');
const fail = msg => { console.error(`build failed: ${msg}`); process.exit(1); };
const warnings = [];

// ---- load tracks --------------------------------------------------------------------------------
function loadTrack(dir) {
  const path = join(TRACKS_DIR, dir, 'track.json');
  let cfg;
  try { cfg = JSON.parse(read(path)); } catch (e) { fail(`${path}: ${e.message}`); }
  for (const k of ['order', 'name', 'tab', 'unit', 'blurb', 'groups'])
    if (!(k in cfg)) fail(`${path}: missing "${k}"`);
  const files = readdirSync(join(TRACKS_DIR, dir)).filter(f => f.endsWith('.md')).sort();
  return { id: dir, ...cfg, files };
}

const tracks = readdirSync(TRACKS_DIR, { withFileTypes: true })
  .filter(d => d.isDirectory() && existsSync(join(TRACKS_DIR, d.name, 'track.json')))
  .map(d => loadTrack(d.name))
  .filter(t => t.files.length)                       // a track with no modules yet stays hidden
  .sort((a, b) => a.order - b.order);

// ---- render modules -----------------------------------------------------------------------------
const META = /<!--\s*day:\s*(\d+)\s*\|\s*short:\s*(.+?)\s*-->/;
const modules = [], templates = [], seen = new Set();
let totalWords = 0, totalScenarios = 0;

for (const t of tracks) {
  for (const file of t.files) {
    const path = join(TRACKS_DIR, t.id, file);
    const id = basename(file, '.md');
    const src = read(path);
    const where = `tracks/${t.id}/${file}`;

    if (seen.has(id)) fail(`${where}: module id "${id}" is used twice`);
    if (id.includes('--')) fail(`${where}: module ids may not contain "--" (reserved for section links)`);
    if (/<\/script/i.test(src)) fail(`${where}: contains </script>`);
    seen.add(id);

    const title = src.match(/^# (.+)$/m)?.[1].trim();
    if (!title) fail(`${where}: missing "# Title" line`);

    let group, short;
    const meta = src.match(META);
    if (meta) [group, short] = [Number(meta[1]), meta[2]];
    else if (t.modules?.[id]) ({ group, short } = t.modules[id]);
    else fail(`${where}: add <!-- day: N | short: Label --> under the title`);
    if (!(String(group) in t.groups)) fail(`${where}: ${t.unit.toLowerCase()} ${group} has no title in tracks/${t.id}/track.json`);

    let html;
    try { html = renderModule(src, id); } catch (e) { fail(`${where}: ${e.message}`); }
    for (const m of html.matchAll(/viewBox="[-\d.]+ [-\d.]+ (\d+) \d+"[^>]*aria-label="([^"]*)"/g))
      if (+m[1] > MAX_DIAGRAM_WIDTH) warnings.push(`${where}: diagram "${m[2]}" is ${m[1]}px wide`);

    const words = src.split(/\s+/).filter(Boolean).length;
    const scenarios = (src.match(/<details class="q">/g) || []).length;
    totalWords += words;
    totalScenarios += scenarios;
    modules.push({ id, title, short, track: t.id, group, mins: Math.max(3, Math.round(words / WORDS_PER_MIN)), scenarios });
    templates.push(`<template id="md-${id}">\n${html}\n</template>`);
  }
}

// Reading order is track order, then day/week, then file name: a module can move to a later day
// without renaming its file (renaming would change its id and lose saved progress).
const trackRank = new Map(tracks.map((t, i) => [t.id, i]));
modules.sort((a, b) => trackRank.get(a.track) - trackRank.get(b.track) || a.group - b.group || (a.id < b.id ? -1 : 1));

// ---- assemble the page --------------------------------------------------------------------------
const trackMeta = tracks.map(({ id, name, tab, unit, blurb, groups }) => ({ id, name, tab, unit, blurb, groups }));
const json = v => JSON.stringify(v).replace(/</g, '\\u003c');      // safe inside <script>
const script = SCRIPTS.map(f => `// ---- ${f} ----\n${read(join(SITE_DIR, 'js', f))}`).join('\n');
const stats = {
  tracks: tracks.length,
  modules: modules.length,
  scenarios: totalScenarios,
  hours: Math.ceil(totalWords / WORDS_PER_MIN / 60),
};

const slots = {
  STYLES: read(join(SITE_DIR, 'styles.css')),
  SCRIPT: `{\n${script}\n}`,
  DATA: `<script type="application/json" id="data">${json({ tracks: trackMeta, modules, stats })}</script>`,
  TEMPLATES: templates.join('\n'),
  ...Object.fromEntries(Object.entries(stats).map(([k, v]) => [`N_${k.toUpperCase()}`, String(v)])),
};
const shell = read(join(SITE_DIR, 'index.html'));
for (const k of ['STYLES', 'SCRIPT', 'DATA', 'TEMPLATES'])
  if (!shell.includes(`{{${k}}}`)) fail(`site/index.html has no {{${k}}} slot`);
// one pass over the shell only, so text inside modules is never treated as a slot
const page = shell.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => k in slots ? slots[k] : fail(`site/index.html: unknown slot ${m}`));

writeFileSync(join(ROOT, 'index.html'), page);
warnings.forEach(w => console.warn(`warning: ${w}`));
const per = tracks.map(t => `${t.id} ${modules.filter(m => m.track === t.id).length}`).join(', ');
console.log(`${modules.length} modules (${per}), ${totalWords} words, ${totalScenarios} scenarios, ${Math.round(page.length / 1024)} KB`);
