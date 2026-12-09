// Markdown → HTML for one module. Everything structural happens here, at build time, so the
// browser only adds interactive bits (copy buttons, figure zoom). Content is never rewritten:
// these steps only add ids, classes and wrappers.
//
// - "# Title" is dropped (the page header shows the title)
// - h2/h3 get stable ids: <module-id>--<heading-slug>, used for section links and search
// - ```flow / ```seq fences become SVG diagrams (diagrams.mjs)
// - fences with a known language are syntax-highlighted (highlight.js); untagged ones stay plain
// - tables get a horizontal-scroll wrapper
// - blockquotes that open with a known bold label become typed callouts
// - `code` inside <summary> (raw HTML, so markdown skips it) becomes <code>
// - a single ~ is literal ("~3 TB" means about 3 TB); only ~~double~~ strikes through
import { Marked } from 'marked';
import hljs from 'highlight.js';
import { flow, seq } from './diagrams.mjs';

const LANG_ALIASES = { proto: 'protobuf', sh: 'bash', shell: 'bash', yml: 'yaml' };

// Callout label (start of the bold text, lower case) → callout type. First match wins.
export const CALLOUTS = [
  ['30 seconds', 'say'], ['2 minutes', 'say'], ['say it', 'say'],
  ['your closing line', 'say'], ['your java elevator pitch', 'say'],
  ['from your work', 'story'],
  ['trap', 'trap'],
  ['rule of thumb', 'rule'],
  ['analogy', 'analogy'], ['in the wild', 'real'], ['remember this', 'recap'],
  ['bad', 'bad'], ['good', 'good'], ['great', 'great'],
];

const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const decode = s => s.replace(/&(amp|lt|gt|quot|#39);/g, (m, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e]));
const plain = html => decode(html.replace(/<[^>]+>/g, ''));
export const slug = (id, text) =>
  `${id}--${text.toLowerCase().replace(/[`*_]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

function codeBlock(code, infostring) {
  const lang = (infostring || '').trim().split(/\s+/)[0].toLowerCase();
  if (lang === 'flow') return flow(code);
  if (lang === 'seq') return seq(code);
  const hl = LANG_ALIASES[lang] || lang;
  if (hl && hljs.getLanguage(hl)) {
    const html = hljs.highlight(code, { language: hl, ignoreIllegals: true }).value;
    return `<pre data-lang="${escapeHtml(lang)}"><code class="hljs">${html}</code></pre>\n`;
  }
  return `<pre class="plain"><code>${escapeHtml(code)}</code></pre>\n`;
}

function callouts(html) {
  return html.replace(/<blockquote>\s*<p><strong>([^<]+)<\/strong>\s*(?:—\s*)?/g, (whole, label) => {
    const key = label.trim().toLowerCase();
    const hit = CALLOUTS.find(([prefix]) => key.startsWith(prefix));
    if (!hit) return whole;
    const timed = /^\d/.test(key) ? ' callout-timed' : '';     // "30 seconds", "2 minutes": spoken answers
    return `<blockquote class="callout callout-${hit[1]}${timed}"><p><strong class="callout-label">${label}</strong> `;
  });
}

// GFM turns ~text~ into strikethrough, but modules use ~ to mean "about" (~500 B, ~3 TB).
// Only ~~double tildes~~ strike through; a single ~ stays a literal character.
function del(src) {
  const m = /^~~(?=\S)([\s\S]*?\S)~~(?!~)/.exec(src);
  if (m) return { type: 'del', raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
  return undefined;                                   // not false: false would fall back to the default
}

export function renderModule(source, id) {
  const used = new Map();
  const marked = new Marked({
    tokenizer: { del },
    renderer: {
      code: codeBlock,
      heading(text, level) {
        if (level === 1) return '';
        let hid = slug(id, plain(text));
        const n = (used.get(hid) || 0) + 1;
        used.set(hid, n);
        if (n > 1) hid += `-${n}`;
        return `<h${level} id="${hid}">${text}</h${level}>\n`;
      },
    },
  });
  let html = marked.parse(source);
  html = html.replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, '</table></div>');
  html = html.replace(/<summary>([\s\S]*?)<\/summary>/g, (m, s) => `<summary>${s.replace(/`([^`]+)`/g, '<code>$1</code>')}</summary>`);
  return callouts(html);
}
