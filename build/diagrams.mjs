// Build-time SVG diagrams for ```flow (architecture) and ```seq (request flow) code blocks.
// Syntax is documented in docs/AUTHORING.md. Colours come from CSS variables in site/styles.css,
// so diagrams follow the reader's theme. Text widths come from real font metrics (font-metrics.mjs).
import { nodeTextWidth, labelTextWidth } from './font-metrics.mjs';
let uid = 0;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const NW = nodeTextWidth;     // node text width (13px semibold)
const LW = labelTextWidth;    // edge / message label width (11.5px medium)
const r1 = n => Math.round(n * 10) / 10;

function wrap(label, max = 22) {
  const out = [];
  for (const part of label.split('\\n')) {
    if (part.length <= max) { out.push(part); continue; }
    let line = '';
    for (const w of part.split(' ')) {
      if (line && (line + ' ' + w).length > max) { out.push(line); line = w; } else line = line ? line + ' ' + w : w;
    }
    if (line) out.push(line);
  }
  return out;
}

const bez = (p, t) => {
  const u = 1 - t;
  return [u * u * u * p[0][0] + 3 * u * u * t * p[1][0] + 3 * u * t * t * p[2][0] + t * t * t * p[3][0],
          u * u * u * p[0][1] + 3 * u * u * t * p[1][1] + 3 * u * t * t * p[2][1] + t * t * t * p[3][1]];
};

function figure(svg, title, note) {
  const cap = (title ? esc(title) : '') + (note ? `<span class="lg">${esc(note)}</span>` : '');
  return `<figure class="dg">${svg}${cap ? `<figcaption>${cap}</figcaption>` : ''}</figure>\n`;
}

function svgOpen(minX, minY, w, h, label) {
  w = Math.ceil(w); h = Math.ceil(h);
  return `<svg viewBox="${r1(minX)} ${r1(minY)} ${w} ${h}" style="width:${w}px;max-width:100%;min-width:min(${w}px,560px)" role="img" aria-label="${esc(label || 'Diagram')}" xmlns="http://www.w3.org/2000/svg">`;
}

function defs(id) {
  return `<defs><marker id="a${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ah" d="M0,0 L10,5 L0,10 z"/></marker>` +
    `<marker id="b${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ahb" d="M0,0 L10,5 L0,10 z"/></marker></defs>`;
}

function labelBox(text, x, y, anchor = 'middle') {
  text = text.replace(/\\n/g, ' ');
  const w = LW(text) + 8, h = 16;
  const rx = anchor === 'middle' ? x - w / 2 : anchor === 'start' ? x - 2 : x - w + 2;
  return { svg: `<rect class="lbg" x="${r1(rx)}" y="${r1(y - h / 2)}" width="${r1(w)}" height="${h}" rx="3"/><text class="lt" x="${r1(anchor === 'middle' ? x : anchor === 'start' ? x + 2 : x - 2)}" y="${r1(y + 4)}" text-anchor="${anchor}">${esc(text)}</text>`,
           box: [rx, y - h / 2, rx + w, y + h / 2] };
}

// ---------------------------------------------------------------- flow
export function flow(src) {
  const nodes = new Map(), edges = [];
  let title = '', dir = 'TB', fixed = false;
  const node = id => { if (!nodes.has(id)) nodes.set(id, { id, label: id, kind: 'svc', idx: nodes.size }); return nodes.get(id); };
  for (const raw of src.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let m;
    if ((m = line.match(/^title\s*:\s*(.+)$/i))) { title = m[1]; continue; }
    if ((m = line.match(/^dir\s*:\s*(LR|TB)$/i))) { dir = m[1].toUpperCase(); continue; }
    if ((m = line.match(/^order\s*:\s*fixed$/i))) { fixed = true; continue; }
    if ((m = line.match(/^([\w-]+)\s*(<->|-->|->)\s*([\w-]+(?:\s*,\s*[\w-]+)*)\s*(?::\s*(.*))?$/))) {
      const a = node(m[1]);
      for (const t of m[3].split(',').map(s => s.trim())) edges.push({ a, b: node(t), type: m[2], label: (m[4] || '').trim() });
      continue;
    }
    if ((m = line.match(/^([\w-]+)\s*:\s*(.+?)\s*(?:\[(\w+)\])?\s*(?:@(\d+))?$/))) {
      const n = node(m[1]); n.label = m[2]; if (m[3]) n.kind = m[3]; if (m[4] !== undefined) n.force = +m[4];
      continue;
    }
    throw new Error('flow: cannot parse line: ' + line);
  }
  const list = [...nodes.values()].sort((x, y) => x.idx - y.idx);
  const out = new Map(list.map(n => [n, []]));
  edges.forEach(e => out.get(e.a).push(e));

  // back edges (cycles) are drawn but ignored for ranking
  const state = new Map();
  const visit = n => {
    state.set(n, 1);
    for (const e of out.get(n)) { const s = state.get(e.b); if (s === 1) e.back = true; else if (!s) visit(e.b); }
    state.set(n, 2);
  };
  list.forEach(n => { if (!state.get(n)) visit(n); });
  const fwd = edges.filter(e => !e.back && e.a !== e.b);

  // longest-path ranks, honouring @rank
  const indeg = new Map(list.map(n => [n, 0]));
  fwd.forEach(e => indeg.set(e.b, indeg.get(e.b) + 1));
  const hadIn = new Map(list.map(n => [n, indeg.get(n) > 0]));
  list.forEach(n => { n.rank = 0; });
  const q = list.filter(n => !indeg.get(n));
  while (q.length) {
    const n = q.shift();
    if (n.force !== undefined) n.rank = n.force;
    for (const e of fwd) if (e.a === n) {
      e.b.rank = Math.max(e.b.rank, n.rank + 1);
      indeg.set(e.b, indeg.get(e.b) - 1);
      if (!indeg.get(e.b)) q.push(e.b);
    }
  }
  // pull secondary sources (cron jobs, admin tools) next to what they feed
  list.forEach((n, i) => {
    if (i === 0 || hadIn.get(n) || n.force !== undefined) return;
    const kids = fwd.filter(e => e.a === n).map(e => e.b.rank);
    if (kids.length) n.rank = Math.max(n.rank, Math.min(...kids) - 1);
  });
  list.forEach(n => { if (n.force !== undefined) n.rank = n.force; });

  const R = Math.max(...list.map(n => n.rank));
  const ranks = [...Array(R + 1)].map(() => []);
  list.forEach(n => ranks[n.rank].push(n));
  const norm = r => r.forEach((n, i) => { n.o = r.length > 1 ? i / (r.length - 1) : 0.5; });
  ranks.forEach(norm);
  if (!fixed) {
    const nb = (n, side) => edges.filter(e => e.a !== e.b).flatMap(e => {
      const o = e.a === n ? e.b : e.b === n ? e.a : null;
      return o && (side < 0 ? o.rank < n.rank : o.rank > n.rank) ? [o] : [];
    });
    for (let it = 0; it < 4; it++) {
      const down = it % 2 === 0;
      for (const r of (down ? ranks.slice(1) : ranks.slice(0, -1).reverse())) {
        r.forEach(n => { const ns = nb(n, down ? -1 : 1); n.bc = ns.length ? ns.reduce((s, x) => s + x.o, 0) / ns.length : n.o; });
        r.sort((x, y) => x.bc - y.bc || x.idx - y.idx);
        norm(r);
      }
    }
  }

  // sizes
  list.forEach(n => {
    n.lines = wrap(n.label);
    const extra = n.kind === 'queue' ? 16 : n.kind === 'store' ? 12 : 0;
    n.w = Math.max(92, Math.max(...n.lines.map(NW)) + 28 + extra);
    n.h = Math.max(40, n.lines.length * 16 + 20) + (n.kind === 'db' ? 12 : 0);
  });

  const LR = dir === 'LR';
  const hasLabelInto = r => Math.max(0, ...fwd.filter(e => e.b.rank === r && e.label).map(e => LW(e.label) + 24));
  if (LR) {
    let x = 0;
    const colX = [], colW = [];
    ranks.forEach((r, i) => {
      if (i > 0) x += Math.max(56, hasLabelInto(i));
      colW[i] = Math.max(...r.map(n => n.w)); colX[i] = x; x += colW[i];
    });
    const VG = 26;
    const colH = ranks.map(r => r.reduce((s, n) => s + n.h, 0) + VG * (r.length - 1));
    const H0 = Math.max(...colH);
    ranks.forEach((r, i) => {
      let y = (H0 - colH[i]) / 2;
      r.forEach(n => { n.x = colX[i] + (colW[i] - n.w) / 2; n.y = y; y += n.h + VG; });
    });
    ranks.colX = colX; ranks.colW = colW;
  } else {
    let y = 0;
    const rowY = [], rowH = [];
    // rows get taller when three or more labelled edges cross the same gap, so their labels can stagger
    const labelsInto = r => fwd.filter(e => e.b.rank === r && e.label).length;
    ranks.forEach((r, i) => { if (i > 0) y += 58 + 16 * Math.max(0, labelsInto(i) - 2); rowH[i] = Math.max(...r.map(n => n.h)); rowY[i] = y; y += rowH[i]; });
    const HG = 30;
    const rowW = ranks.map(r => r.reduce((s, n) => s + n.w, 0) + HG * (r.length - 1));
    const W0 = Math.max(...rowW);
    ranks.forEach((r, i) => {
      let x = (W0 - rowW[i]) / 2;
      r.forEach(n => { n.x = x; n.y = rowY[i] + (rowH[i] - n.h) / 2; x += n.w + HG; });
    });
  }

  // ports: spread several edges that meet one side of a node
  const ports = new Map();
  const addPort = (n, side, e, other) => { const k = n.id + side; if (!ports.has(k)) ports.set(k, []); ports.get(k).push({ e, other, n, side }); };
  const adjacent = (a, b) => Math.abs(ranks[a.rank].indexOf(a) - ranks[b.rank].indexOf(b)) === 1;
  edges.forEach(e => {
    const { a, b } = e;
    if (a === b) { e.kind = 'self'; return; }
    if (a.rank === b.rank) {
      if (adjacent(a, b)) e.kind = 'adj';
      else { e.kind = 'same'; addPort(a, LR ? 'R' : 'B', e, b); addPort(b, LR ? 'R' : 'B', e, a); }
    } else if (b.rank > a.rank && !e.back) { e.kind = 'fwd'; addPort(a, LR ? 'R' : 'B', e, b); addPort(b, LR ? 'L' : 'T', e, a); }
    else { e.kind = 'back'; addPort(a, LR ? 'T' : 'L', e, b); addPort(b, LR ? 'T' : 'L', e, a); }
  });
  const pt = new Map();
  for (const arr of ports.values()) {
    const { n, side } = arr[0];
    const vert = side === 'L' || side === 'R';
    arr.sort((p, q) => (vert ? (p.other.y + p.other.h / 2) - (q.other.y + q.other.h / 2) : (p.other.x + p.other.w / 2) - (q.other.x + q.other.w / 2)));
    arr.forEach((p, k) => {
      const f = (k + 1) / (arr.length + 1);
      const spread = 0.5 + (f - 0.5) * 0.7;
      const xy = side === 'L' ? [n.x, n.y + n.h * spread] : side === 'R' ? [n.x + n.w, n.y + n.h * spread]
        : side === 'T' ? [n.x + n.w * spread, n.y] : [n.x + n.w * spread, n.y + n.h];
      pt.set(p.e.toString() + (p.e === p.other ? '' : '') + (p.n === p.e.a ? 'a' : 'b') + edges.indexOf(p.e), xy);
    });
  }
  const P = (e, end) => pt.get(e.toString() + end + edges.indexOf(e));

  const id = ++uid;
  const parts = [], boxes = [];
  list.forEach(n => boxes.push([n.x, n.y, n.x + n.w, n.y + n.h]));
  const edgeSvg = [], labelSvg = [];
  const detours = [0, 0];
  // Edge labels: try the middle of the edge first, then slide along it (and then along its other
  // side) until the label is clear of nodes and of labels already placed. If nowhere is clear, the
  // middle wins.
  const nodeBoxes = list.map(n => [n.x, n.y - (n.kind === 'worker' ? 5 : 0), n.x + n.w + (n.kind === 'worker' ? 5 : 0), n.y + n.h]);
  const placed = [];
  const clash = (b, others, pad) => others.some(o => b[0] < o[2] + pad && b[2] > o[0] - pad && b[1] < o[3] + pad && b[3] > o[1] - pad);
  const placeLabel = (text, at) => {
    let first = null;
    for (const flip of [false, true]) for (const t of [0.5, 0.4, 0.6, 0.32, 0.68, 0.25, 0.75]) {
      const { x, y, anchor } = at(t, flip);
      const L = labelBox(text, x, y, anchor);
      first = first || L;
      if (!clash(L.box, placed, 2) && !clash(L.box, nodeBoxes, 1)) { placed.push(L.box); return L; }
    }
    placed.push(first.box);
    return first;
  };
  edges.forEach(e => {
    const { a, b } = e;
    let p, lab = null, poly = null;
    if (e.kind === 'self') {
      const x = a.x + a.w, y = a.y + a.h / 2;
      p = [[x, y - 8], [x + 40, y - 30], [x + 40, y + 30], [x, y + 8]];
      if (e.label) lab = () => ({ x: x + 36, y, anchor: 'start' });
    } else if (e.kind === 'adj') {
      if (LR) { const up = a.y < b.y; const y0 = up ? a.y + a.h : a.y, y3 = up ? b.y : b.y + b.h; const x0 = a.x + a.w / 2, x3 = b.x + b.w / 2; p = [[x0, y0], [x0, (y0 + y3) / 2], [x3, (y0 + y3) / 2], [x3, y3]]; }
      else { const lt = a.x < b.x; const x0 = lt ? a.x + a.w : a.x, x3 = lt ? b.x : b.x + b.w; const y0 = a.y + a.h / 2, y3 = b.y + b.h / 2; p = [[x0, y0], [(x0 + x3) / 2, y0], [(x0 + x3) / 2, y3], [x3, y3]]; }
      if (e.label) lab = t => { const m = bez(p, t); return LR ? { x: m[0] + 6, y: m[1], anchor: 'start' } : { x: m[0], y: m[1] - 12, anchor: 'middle' }; };
    } else if (e.kind === 'same') {
      const [x0, y0] = P(e, 'a'), [x3, y3] = P(e, 'b');
      p = LR ? [[x0, y0], [x0 + 46, y0], [x3 + 46, y3], [x3, y3]] : [[x0, y0], [x0, y0 + 46], [x3, y3 + 46], [x3, y3]];
      if (e.label) lab = t => { const m = bez(p, t); return { x: m[0] + (LR ? 4 : 0), y: m[1] + (LR ? 0 : 10), anchor: LR ? 'start' : 'middle' }; };
    } else if (e.kind === 'fwd') {
      const [x0, y0] = P(e, 'a'), [x3, y3] = P(e, 'b');
      if (LR) {
        const dx = Math.max(24, (x3 - x0) * 0.5);
        p = [[x0, y0], [x0 + dx, y0], [x3 - dx, y3], [x3, y3]];
        if (e.label) {
          const colStart = ranks.colX[b.rank];
          const prevEnd = ranks.colX[b.rank - 1] + ranks.colW[b.rank - 1];
          const lx = (colStart + prevEnd) / 2;
          let lo = 0, hi = 1;
          for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (bez(p, mid)[0] < lx) lo = mid; else hi = mid; }
          const home = { x: lx, y: bez(p, lo)[1], anchor: 'middle' };   // centred in the gap between columns
          lab = t => { if (t === 0.5) return home; const m = bez(p, t); return { x: m[0], y: m[1], anchor: 'middle' }; };
        }
      } else {
        const dy = Math.max(20, (y3 - y0) * 0.5);
        p = [[x0, y0], [x0, y0 + dy], [x3, y3 - dy], [x3, y3]];
        if (e.label) lab = (t, flip) => {
          const m = bez(p, t), left = (x3 < x0 - 4) !== !!flip;     // flip: try the other side of the edge
          return { x: m[0] + (left ? -6 : 6), y: m[1], anchor: left ? 'end' : 'start' };
        };
      }
      // long edges that would cut through boxes are routed around the side
      const mids = list.filter(n => n.rank > a.rank && n.rank < b.rank);
      const hit = mids.length && [0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85].some(t => {
        const [x, y] = bez(p, t);
        return mids.some(n => x > n.x - 8 && x < n.x + n.w + 8 && y > n.y - 8 && y < n.y + n.h + 8);
      });
      if (hit) {
        const gap = (r, after) => {
          const A = ranks[r], B = ranks[r + 1];
          return LR ? (Math.max(...A.map(n => n.x + n.w)) + Math.min(...B.map(n => n.x))) / 2
                    : (Math.max(...A.map(n => n.y + n.h)) + Math.min(...B.map(n => n.y))) / 2;
        };
        const g1 = gap(a.rank), g2 = gap(b.rank - 1);
        const lowS = Math.min(...mids.map(n => LR ? n.y : n.x)) - 26, highS = Math.max(...mids.map(n => LR ? n.y + n.h : n.x + n.w)) + 26;
        const c0 = LR ? y0 : x0, c3 = LR ? y3 : x3;
        const useLow = Math.abs(lowS - c0) + Math.abs(lowS - c3) <= Math.abs(highS - c0) + Math.abs(highS - c3);
        detours[useLow ? 0 : 1]++;
        const sd = useLow ? lowS - 12 * (detours[0] - 1) : highS + 12 * (detours[1] - 1);
        poly = LR ? [[x0, y0], [g1, y0], [g1, sd], [g2, sd], [g2, y3], [x3, y3]]
                  : [[x0, y0], [x0, g1], [sd, g1], [sd, g2], [x3, g2], [x3, y3]];
        if (e.label) lab = () => (LR ? { x: (g1 + g2) / 2, y: sd, anchor: 'middle' }
                                     : { x: sd + (useLow ? -6 : 6), y: (g1 + g2) / 2, anchor: useLow ? 'end' : 'start' });
      }
    } else { // back
      const [x0, y0] = P(e, 'a'), [x3, y3] = P(e, 'b');
      const lo = Math.min(a.rank, b.rank), hi = Math.max(a.rank, b.rank);
      const between = list.filter(n => n.rank >= lo && n.rank <= hi);
      if (LR) {
        const top = Math.min(...between.map(n => n.y)) - 22;
        const yc = (4 * top - (y0 + y3) / 2) / 3;
        p = [[x0, y0], [x0, yc], [x3, yc], [x3, y3]];
      } else {
        const left = Math.min(...between.map(n => n.x)) - 22;
        const xc = (4 * left - (x0 + x3) / 2) / 3;
        p = [[x0, y0], [xc, y0], [xc, y3], [x3, y3]];
      }
      if (e.label) lab = t => { const m = bez(p, t); return { x: m[0], y: m[1], anchor: 'middle' }; };
    }
    const async = e.type === '-->';
    let d;
    if (poly) {
      d = `M${r1(poly[0][0])},${r1(poly[0][1])}`;
      for (let i = 1; i < poly.length - 1; i++) {
        const [px, py] = poly[i - 1], [cx, cy] = poly[i], [nx, ny] = poly[i + 1];
        const l1 = Math.hypot(cx - px, cy - py), l2 = Math.hypot(nx - cx, ny - cy);
        const rr = Math.min(9, l1 / 2, l2 / 2);
        const ax = cx - (cx - px) / (l1 || 1) * rr, ay = cy - (cy - py) / (l1 || 1) * rr;
        const bx = cx + (nx - cx) / (l2 || 1) * rr, by = cy + (ny - cy) / (l2 || 1) * rr;
        d += ` L${r1(ax)},${r1(ay)} Q${r1(cx)},${r1(cy)} ${r1(bx)},${r1(by)}`;
      }
      const last = poly[poly.length - 1];
      d += ` L${r1(last[0])},${r1(last[1])}`;
      poly.forEach(([x, y]) => boxes.push([x, y, x, y]));
    } else {
      d = `M${r1(p[0][0])},${r1(p[0][1])} C${r1(p[1][0])},${r1(p[1][1])} ${r1(p[2][0])},${r1(p[2][1])} ${r1(p[3][0])},${r1(p[3][1])}`;
      for (let t = 0; t <= 1.0001; t += 0.05) { const [x, y] = bez(p, t); boxes.push([x, y, x, y]); }
    }
    const mk = `url(#${async ? 'b' : 'a'}${id})`;
    edgeSvg.push(`<path class="e${async ? ' as' : ''}" d="${d}" marker-end="${mk}"${e.type === '<->' ? ` marker-start="${mk}"` : ''}/>`);
    if (lab) { const L = placeLabel(e.label, lab); labelSvg.push(L.svg); boxes.push(L.box); }
  });

  list.forEach(n => {
    const { x, y, w, h } = n;
    let shape;
    switch (n.kind) {
      case 'db': {
        const ry = 6;
        shape = `<path class="n db" d="M${r1(x)},${r1(y + ry)} v${r1(h - 2 * ry)} a${r1(w / 2)},${ry} 0 0,0 ${r1(w)},0 v${r1(-(h - 2 * ry))}"/><ellipse class="n db" cx="${r1(x + w / 2)}" cy="${r1(y + ry)}" rx="${r1(w / 2)}" ry="${ry}"/>`;
        break;
      }
      case 'queue':
        shape = `<rect class="n queue" x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="4"/>` +
          [8, 13, 18].map(o => `<line class="qs" x1="${r1(x + w - o)}" y1="${r1(y + 8)}" x2="${r1(x + w - o)}" y2="${r1(y + h - 8)}"/>`).join('');
        break;
      case 'store':
        shape = `<path class="n store" d="M${r1(x)},${r1(y)} h${r1(w)} l-7,${r1(h)} h${r1(-(w - 14))} z"/>`;
        break;
      case 'worker':
        shape = `<rect class="n svc" x="${r1(x + 5)}" y="${r1(y - 5)}" width="${r1(w)}" height="${r1(h)}" rx="8"/><rect class="n svc" x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="8"/>`;
        boxes.push([x, y - 5, x + w + 5, y + h]);
        break;
      default:
        shape = `<rect class="n ${esc(n.kind)}" x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="${n.kind === 'client' ? 18 : 8}"/>`;
    }
    const cx = x + (w - (n.kind === 'queue' ? 16 : 0)) / 2;
    const cy = y + h / 2 + (n.kind === 'db' ? 4 : 0);
    const t0 = cy - (n.lines.length - 1) * 8 + 4.5;
    const text = `<text class="nt" text-anchor="middle">${n.lines.map((l, i) => `<tspan x="${r1(cx)}" y="${r1(t0 + i * 16)}">${esc(l)}</tspan>`).join('')}</text>`;
    parts.push(`<g>${shape}${text}</g>`);
  });

  const pad = 10;
  const minX = Math.min(...boxes.map(b => b[0])) - pad, minY = Math.min(...boxes.map(b => b[1])) - pad;
  const maxX = Math.max(...boxes.map(b => b[2])) + pad, maxY = Math.max(...boxes.map(b => b[3])) + pad;
  const svg = svgOpen(minX, minY, maxX - minX, maxY - minY, title) + defs(id) + edgeSvg.join('') + parts.join('') + labelSvg.join('') + '</svg>';
  return figure(svg, title, edges.some(e => e.type === '-->') ? 'dashed = asynchronous' : '');
}

// ---------------------------------------------------------------- seq
export function seq(src) {
  let title = '';
  const parts = [], items = [];
  const P = name => { name = name.trim(); let p = parts.find(x => x.name === name); if (!p) { p = { name, idx: parts.length }; parts.push(p); } return p; };
  for (const raw of src.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let m;
    if ((m = line.match(/^title\s*:\s*(.+)$/i))) { title = m[1]; continue; }
    if ((m = line.match(/^participants\s*:\s*(.+)$/i))) { m[1].split(',').forEach(P); continue; }
    if ((m = line.match(/^==\s*(.*?)\s*==$/))) { items.push({ t: 'div', text: m[1] }); continue; }
    if ((m = line.match(/^note\s+(.+?)(?:\s*\.\.\s*(.+?))?\s*:\s*(.+)$/i))) { items.push({ t: 'note', a: P(m[1]), b: P(m[2] || m[1]), text: m[3] }); continue; }
    if ((m = line.match(/^(.+?)\s*(-->|->)\s*(.+?)\s*:\s*(.*)$/))) { items.push({ t: 'msg', a: P(m[1]), b: P(m[3]), dashed: m[2] === '-->', text: m[4] }); continue; }
    throw new Error('seq: cannot parse line: ' + line);
  }
  let n = 0;
  items.forEach(it => { if (it.t === 'msg') it.label = `${++n}. ${it.text}`; });
  parts.forEach(p => { p.lines = wrap(p.name, 16); p.w = Math.max(96, Math.max(...p.lines.map(NW)) + 24); });
  const hh = Math.max(...parts.map(p => p.lines.length)) * 16 + 18;
  const gaps = parts.slice(1).map((p, i) => (parts[i].w + p.w) / 2 + 24);
  let rightExtra = 0;
  const msgs = items.filter(it => it.t === 'msg' || it.t === 'note');
  msgs.sort((x, y) => Math.abs(x.a.idx - x.b.idx) - Math.abs(y.a.idx - y.b.idx));
  for (const it of msgs) {
    const lo = Math.min(it.a.idx, it.b.idx), hi = Math.max(it.a.idx, it.b.idx);
    const textW = Math.max(...wrap(it.t === 'msg' ? it.label : it.text, it.t === 'msg' ? (it.a === it.b ? 24 : 28) : 34).map(LW));
    if (lo === hi) {
      const need = it.t === 'msg' ? (lo < gaps.length ? 84 : textW + 52) : textW / 2 + 20;
      if (lo < gaps.length) gaps[lo] = Math.max(gaps[lo], need + (it.t === 'msg' ? 0 : parts[lo + 1].w / 2));
      else rightExtra = Math.max(rightExtra, need);
      if (it.t === 'note' && lo > 0) gaps[lo - 1] = Math.max(gaps[lo - 1], textW / 2 + 20 + parts[lo - 1].w / 2);
      continue;
    }
    const need = textW + (it.t === 'msg' ? 18 : 0);
    let have = 0; for (let i = lo; i < hi; i++) have += gaps[i];
    if (need > have) for (let i = lo; i < hi; i++) gaps[i] += (need - have) / (hi - lo);
  }
  const cx = [16 + parts[0].w / 2];
  gaps.forEach((g, i) => cx.push(cx[i] + g));
  const id = ++uid;
  const body = [];
  let y = 12 + hh + 22;
  for (const it of items) {
    if (it.t === 'msg') {
      const x0 = cx[it.a.idx], x3 = cx[it.b.idx];
      const cls = `m${it.dashed ? ' as' : ''}`;
      const mk = `url(#${it.dashed ? 'b' : 'a'}${id})`;
      if (it.a === it.b) {
        y += 6;
        const ls = wrap(it.label, 24);
        const bw = Math.max(...ls.map(LW)) + 8;
        body.push(`<rect class="lbg" x="${r1(x0 + 34)}" y="${r1(y + 3)}" width="${r1(bw)}" height="${ls.length * 13 + 4}" rx="3"/>`);
        body.push(`<text class="lt">${ls.map((l, k) => `<tspan x="${r1(x0 + 38)}" y="${r1(y + 14 + k * 13)}">${esc(l)}</tspan>`).join('')}</text>`);
        body.push(`<path class="${cls}" d="M${r1(x0)},${r1(y)} h30 v20 h-28" marker-end="${mk}"/>`);
        y += Math.max(38, 14 + ls.length * 13 + 10);
      } else {
        const ls = wrap(it.label, 28);
        y += 18 + (ls.length - 1) * 13;
        body.push(`<text class="lt" text-anchor="middle">${ls.map((l, k) => `<tspan x="${r1((x0 + x3) / 2)}" y="${r1(y - 6 - (ls.length - 1 - k) * 13)}">${esc(l)}</tspan>`).join('')}</text>`);
        const dir = x3 > x0 ? 1 : -1;
        body.push(`<path class="${cls}" d="M${r1(x0)},${r1(y)} H${r1(x3 - dir * 2)}" marker-end="${mk}"/>`);
        y += 14;
      }
    } else if (it.t === 'note') {
      const lines = wrap(it.text, 34);
      const lo = Math.min(it.a.idx, it.b.idx), hi = Math.max(it.a.idx, it.b.idx);
      const tw = Math.max(...lines.map(LW)) + 20;
      const span = cx[hi] - cx[lo];
      const w = Math.max(tw, span + (lo === hi ? 0 : 60));
      const x = (cx[lo] + cx[hi]) / 2 - w / 2;
      const h = lines.length * 15 + 12;
      y += 8;
      body.push(`<rect class="note" x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${h}" rx="4"/>`);
      body.push(`<text class="lt nt2" text-anchor="middle">${lines.map((l, i) => `<tspan x="${r1(x + w / 2)}" y="${r1(y + 18 + i * 15)}">${esc(l)}</tspan>`).join('')}</text>`);
      y += h + 6;
    } else {
      y += 16;
      body.push({ div: it.text, y });
      y += 10;
    }
  }
  y += 14;
  const W = cx[cx.length - 1] + parts[parts.length - 1].w / 2 + 16 + rightExtra;
  const out = [];
  parts.forEach((p, i) => {
    out.push(`<line class="ll" x1="${r1(cx[i])}" y1="${12 + hh}" x2="${r1(cx[i])}" y2="${r1(y)}"/>`);
    out.push(`<rect class="n svc" x="${r1(cx[i] - p.w / 2)}" y="12" width="${r1(p.w)}" height="${hh}" rx="8"/>`);
    const t0 = 12 + hh / 2 - (p.lines.length - 1) * 8 + 4.5;
    out.push(`<text class="nt" text-anchor="middle">${p.lines.map((l, k) => `<tspan x="${r1(cx[i])}" y="${r1(t0 + k * 16)}">${esc(l)}</tspan>`).join('')}</text>`);
  });
  const rendered = body.map(b => {
    if (typeof b === 'string') return b;
    const L = labelBox(b.div, W / 2, b.y, 'middle');
    return `<line class="dv" x1="8" y1="${r1(b.y)}" x2="${r1(W - 8)}" y2="${r1(b.y)}"/>${L.svg}`;
  });
  const svg = svgOpen(0, 0, W, y + 6, title) + defs(id) + out.join('') + rendered.join('') + '</svg>';
  return figure(svg, title, items.some(it => it.dashed) ? 'dashed = response or asynchronous' : '');
}
