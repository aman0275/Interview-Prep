// Full-text search over every module, by section. The index is built from the embedded module
// templates the first time someone searches, then kept in memory.
const search = (() => {
  let index = null;

  function buildIndex() {
    index = [];
    for (const m of MODS) {
      const tpl = document.getElementById(`md-${m.id}`);
      if (!tpl) continue;
      let section = { m, anchor: '', heading: m.title, text: '' };
      const flush = () => {
        if (!section.text.trim() && !section.anchor) return;
        section.text = section.text.replace(/\s+/g, ' ').trim();
        section.low = section.text.toLowerCase();
        section.headLow = section.heading.toLowerCase();
        section.titleLow = m.title.toLowerCase();
        index.push(section);
      };
      for (const el of tpl.content.children) {
        if (el.tagName === 'H2' || el.tagName === 'H3') {
          flush();
          section = { m, anchor: el.id, heading: el.textContent.trim(), text: '' };
        } else {
          section.text += ` ${el.textContent}`;
        }
      }
      flush();
    }
  }

  const occurrences = (hay, needle) => {
    let n = 0;
    for (let i = hay.indexOf(needle); i > -1 && n < 20; i = hay.indexOf(needle, i + needle.length)) n++;
    return n;
  };
  const termsOf = q => [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))];

  // Every term must appear in the section (text, heading or module title). Headings and titles weigh most.
  function query(q, limit = 30) {
    const terms = termsOf(q);
    if (!terms.length || q.trim().length < 2) return [];
    if (!index) buildIndex();
    const hits = [];
    for (const s of index) {
      let score = 0;
      let ok = true;
      for (const t of terms) {
        const inText = occurrences(s.low, t);
        const inHead = s.headLow.includes(t);
        const inTitle = s.titleLow.includes(t);
        if (!inText && !inHead && !inTitle) { ok = false; break; }
        score += Math.min(inText, 8) + (inHead ? 30 : 0) + (inTitle ? 12 : 0);
      }
      if (ok) hits.push({ s, score });
    }
    hits.sort((a, b) => b.score - a.score);
    const perModule = new Map();
    return hits.filter(h => {
      const n = (perModule.get(h.s.m.id) || 0) + 1;
      perModule.set(h.s.m.id, n);
      return n <= 3;                                // keep one module from flooding the list
    }).slice(0, limit).map(h => h.s);
  }

  // A short excerpt around the first match, escaped, with every term wrapped in <mark>.
  function snippet(s, q) {
    const terms = termsOf(q);
    const first = Math.min(...terms.map(t => s.low.indexOf(t)).filter(i => i > -1));
    if (!Number.isFinite(first)) return esc(s.text.slice(0, 140)) + (s.text.length > 140 ? '…' : '');
    const start = Math.max(0, first - 60);
    const raw = s.text.slice(start, start + 170);
    const pattern = new RegExp(`(${terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    // split() with a capture group puts the matches at odd indexes; escape every part separately
    const html = raw.split(pattern).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('');
    return (start ? '…' : '') + html + (start + 170 < s.text.length ? '…' : '');
  }

  return { query, snippet };
})();
