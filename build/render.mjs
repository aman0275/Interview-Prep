// Render each markdown module to HTML: node render.mjs <in.md>... -> JSON {stem: html}
// ```flow and ```seq code blocks become SVG diagrams (see diagrams.mjs).
import { marked } from 'marked';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { flow, seq } from './diagrams.mjs';

marked.use({
  renderer: {
    code(code, infostring) {
      const text = typeof code === 'object' ? code.text : code;
      const lang = ((typeof code === 'object' ? code.lang : infostring) || '').trim();
      if (lang === 'flow') return flow(text);
      if (lang === 'seq') return seq(text);
      return false;
    },
  },
});

const out = {};
for (const f of process.argv.slice(2)) {
  try {
    const html = marked.parse(readFileSync(f, 'utf8'));
    for (const m of html.matchAll(/viewBox="[-\d.]+ [-\d.]+ (\d+) \d+"[^>]*aria-label="([^"]*)"/g))
      if (+m[1] > 860) process.stderr.write(`warning: ${basename(f)}: diagram "${m[2]}" is ${m[1]}px wide\n`);
    out[basename(f, '.md')] = html;
  }
  catch (e) { process.stderr.write(`${f}: ${e.message}\n`); process.exit(1); }
}
process.stdout.write(JSON.stringify(out));
