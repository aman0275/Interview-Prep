// Render each markdown module to HTML: node render.mjs <in.md>... -> JSON {stem: html}
import { marked } from 'marked';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
const out = {};
for (const f of process.argv.slice(2)) out[basename(f, '.md')] = marked.parse(readFileSync(f, 'utf8'));
process.stdout.write(JSON.stringify(out));
