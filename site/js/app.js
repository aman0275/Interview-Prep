// Routing, rendering and interaction. Routes live in the URL hash:
//   #overview (or empty)        the programme overview
//   #track-<track id>           one track's route
//   #<module id>                a module
//   #<module id>--<section>     a module, scrolled to a section (heading ids are built this way)

const ui = {
  main: $('#main'),
  nav: $('#nav'),
  sidebar: $('#sidebar'),
  menuBtn: $('#menu-btn'),
  scrim: $('#scrim'),
  readbar: $('#readbar'),
  prefsBtn: $('#prefs-btn'),
  prefs: $('#prefs'),
  search: $('#search'),
  searchInput: $('#search-input'),
  results: $('#search-results'),
  zoom: $('#zoom'),
  zoomBody: $('#zoom-body'),
  zoomTitle: $('#zoom-title'),
};

const state = {
  route: { view: 'home' },
  track: null,          // track shown in the sidebar
  openTracks: new Set(),
  headings: [],          // headings of the module on screen, for the scroll spy
  activeHeading: null,
};

// ---- routing ---------------------------------------------------------------------------------
function parseHash() {
  let h = location.hash.slice(1);
  try { h = decodeURIComponent(h); } catch (e) { /* keep raw */ }
  if (!h || h === 'overview') return { view: 'home' };
  if (h.startsWith('track-') && trackById.has(h.slice(6))) return { view: 'track', track: h.slice(6) };
  const id = h.split('--')[0];
  if (modById.has(id)) return { view: 'module', module: id, anchor: h.includes('--') ? h : null };
  return { view: 'missing', hash: h };
}

function currentTrack(route) {
  if (route.view === 'track') return route.track;
  if (route.view === 'module') return modById.get(route.module).track;
  const last = reading.last();
  return last ? last.module.track : TRACKS[0].id;
}

// ---- module bodies ---------------------------------------------------------------------------
// Each module is cloned from its <template> once, enhanced, and reused on later visits.
const bodies = new Map();

function moduleBody(id) {
  if (bodies.has(id)) return bodies.get(id);
  const tpl = document.getElementById(`md-${id}`);
  if (!tpl) throw new Error(`Module "${id}" is missing from this build`);
  const body = document.createElement('div');
  body.className = 'prose';
  body.append(tpl.content.cloneNode(true));
  enhance(body);
  bodies.set(id, body);
  return body;
}

function enhance(body) {
  for (const h of body.querySelectorAll(':scope > h2[id], :scope > h3[id]')) {
    const a = document.createElement('a');
    a.className = 'anchor';
    a.href = `#${h.id}`;
    h.dataset.title = h.textContent.trim();          // heading text without the "#" added below
    a.setAttribute('aria-label', `Link to section: ${h.dataset.title}`);
    a.textContent = '#';
    h.prepend(a);
  }
  for (const pre of body.querySelectorAll('pre')) {
    const wrap = document.createElement('div');
    const lang = pre.dataset.lang || '';
    wrap.className = 'code';
    wrap.innerHTML = `<div class="code-bar"><span>${esc(lang)}</span><button class="copy" type="button" data-action="copy" aria-label="Copy code">${icon('copy')}<span>Copy</span></button></div>`;
    pre.before(wrap);
    wrap.append(pre);
    pre.tabIndex = 0;                                  // scrollable regions must be keyboard reachable
  }
  for (const fig of body.querySelectorAll('figure.dg')) {
    fig.insertAdjacentHTML('afterbegin', `<button class="zoom" type="button" data-action="zoom" aria-label="Open diagram full size">${icon('expand')}</button>`);
  }
  for (const wrap of body.querySelectorAll('.table-wrap')) wrap.tabIndex = 0;
}

// ---- rendering -------------------------------------------------------------------------------
function renderNav() {
  ui.nav.innerHTML = navView(state.route, state.openTracks);
  const active = ui.nav.querySelector('[aria-current="page"]');
  if (!active) return;
  const box = ui.sidebar.getBoundingClientRect();
  const r = active.getBoundingClientRect();
  if (r.top < box.top + 60 || r.bottom > box.bottom - 40) ui.sidebar.scrollTop += r.top - box.top - box.height / 3;
}

function render(route) {
  state.route = route;
  state.headings = [];
  state.activeHeading = null;
  const track = currentTrack(route);
  if (track !== state.track) state.openTracks = new Set([track]);   // entering another track folds the rest
  state.track = track;
  closeNav();
  try {
    if (route.view === 'module') renderModule(route);
    else {
      ui.main.innerHTML = route.view === 'track' ? trackView(trackById.get(route.track))
        : route.view === 'missing' ? missingView(route.hash) : homeView();
      document.title = route.view === 'track' ? `${trackById.get(route.track).name} · Senior SWE Prep` : 'Senior SWE Prep';
      window.scrollTo(0, 0);
    }
  } catch (err) {
    console.error(err);
    ui.main.innerHTML = errorView(err);
  }
  renderNav();
  updateReadbar();
  const h1 = ui.main.querySelector('h1');
  if (h1 && !route.anchor) h1.focus({ preventScroll: true });
}

function renderModule(route) {
  const m = modById.get(route.module);
  const body = moduleBody(m.id);
  const toc = tocList(body);
  ui.main.innerHTML = `<div class="page page-module"><article class="article">${moduleHead(m, toc)}<div id="body-slot"></div>${moduleFoot(m)}</article>${tocRail(m, toc)}</div>`;
  $('#body-slot').replaceWith(body);
  syncRevealButtons(body);
  document.title = `${m.title} · Senior SWE Prep`;
  state.headings = [...body.querySelectorAll(':scope > h2, :scope > h3')];
  reading.visit(m.id);

  const target = route.anchor && document.getElementById(route.anchor);
  if (target) {
    openAncestors(target);
    target.scrollIntoView();
    // Web fonts can finish loading after this and shift the page: land on the section again
    // unless the reader has already scrolled away.
    const y = window.scrollY;
    document.fonts?.ready.then(() => {
      if (state.route === route && Math.abs(window.scrollY - y) < 2) { target.scrollIntoView(); updateSpy(); }
    });
  } else {
    window.scrollTo(0, 0);
  }
  updateSpy();
  if (!target) reading.setLast(m.id);
}

const openAncestors = el => { for (let d = el.closest('details'); d; d = d.parentElement.closest('details')) d.open = true; };

// ---- scroll: reading progress and "on this page" -----------------------------------------------
function updateReadbar() {
  const article = state.route.view === 'module' && $('.article');
  if (!article) { ui.readbar.style.transform = 'scaleX(0)'; return; }
  const top = article.getBoundingClientRect().top + window.scrollY;
  const span = article.offsetHeight - window.innerHeight;
  ui.readbar.style.transform = `scaleX(${span > 0 ? clamp((window.scrollY - top) / span, 0, 1) : 1})`;
}

const saveSpot = debounce((moduleId, h) => {
  if (state.route.view === 'module' && state.route.module === moduleId) reading.setLast(moduleId, h ? h.id : '', h ? h.dataset.title : '');
}, 700);

function updateSpy() {
  if (!state.headings.length) return;
  const line = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + 12;
  let current = null;
  for (const h of state.headings) {
    if (h.getBoundingClientRect().top <= line) current = h; else break;
  }
  if (current === state.activeHeading) return;
  state.activeHeading = current;
  const id = current ? current.id : '';
  const branch = current && current.tagName === 'H3'
    ? state.headings.slice(0, state.headings.indexOf(current)).reverse().find(h => h.tagName === 'H2')
    : current;
  for (const a of $$('.toc [data-toc]')) a.classList.toggle('is-active', a.dataset.toc === id);
  for (const li of $$('.toc [data-branch]')) li.classList.toggle('is-open', !!branch && li.dataset.branch === branch.id);
  saveSpot(state.route.module, current);
}

const onScroll = perFrame(() => { updateReadbar(); updateSpy(); });

// ---- actions ---------------------------------------------------------------------------------
function setDone(id, on) {
  progress.set(id, on);
  for (const b of $$('[data-action="toggle-done"]')) {
    b.setAttribute('aria-pressed', String(on));
    b.innerHTML = `${icon(on ? 'check' : 'circle')}<span>${on ? 'Done' : 'Mark as done'}</span>`;
  }
  renderNav();
}

function syncRevealButtons(body) {
  const qs = $$('details.q', body);
  const allOpen = qs.length > 0 && qs.every(d => d.open);
  for (const b of $$('[data-action="reveal"]')) {
    b.innerHTML = `${icon('eye')}<span>${allOpen ? 'Hide all answers' : 'Reveal all answers'}</span>`;
    b.setAttribute('aria-pressed', String(allOpen));
  }
}

async function copyCode(btn) {
  const pre = btn.closest('.code').querySelector('pre');
  const label = btn.querySelector('span');
  try {
    await navigator.clipboard.writeText(pre.innerText);
    label.textContent = 'Copied';
  } catch (e) {
    const range = document.createRange();          // clipboard blocked: select it so Ctrl/Cmd+C works
    range.selectNodeContents(pre);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    label.textContent = 'Selected: press Ctrl+C';
  }
  setTimeout(() => { label.textContent = 'Copy'; }, 1800);
}

function openZoom(fig) {
  const svg = fig.querySelector('svg');
  if (!svg) return;
  const clone = svg.cloneNode(true);
  const vb = (svg.getAttribute('viewBox') || '').split(/\s+/).map(Number);
  if (vb.length === 4 && vb[2] > 0) clone.setAttribute('width', String(Math.round(vb[2] * 1.35)));
  clone.removeAttribute('height');
  ui.zoomBody.replaceChildren(clone);
  ui.zoomTitle.textContent = fig.querySelector('figcaption')?.firstChild?.textContent || 'Diagram';
  ui.zoom.showModal();
}

function goRelative(step) {
  if (state.route.view !== 'module') return;
  const i = MODS.indexOf(modById.get(state.route.module));
  const target = MODS[i + step];
  if (target) location.hash = target.id;
}

// ---- sidebar drawer (below 1024px) -----------------------------------------------------------
function openNav() {
  document.body.classList.add('nav-open');
  ui.menuBtn.setAttribute('aria-expanded', 'true');
  (ui.nav.querySelector('[aria-current="page"]') || ui.nav.querySelector('a')).focus({ preventScroll: true });
}
function closeNav() {
  if (!document.body.classList.contains('nav-open')) return;
  document.body.classList.remove('nav-open');
  ui.menuBtn.setAttribute('aria-expanded', 'false');
}

// ---- reading settings ------------------------------------------------------------------------
function togglePrefs(show = ui.prefs.hidden) {
  ui.prefs.hidden = !show;
  ui.prefsBtn.setAttribute('aria-expanded', String(show));
  if (show) {
    for (const input of $$('input', ui.prefs)) input.checked = prefs.value[input.name] === input.value;
    ui.prefs.querySelector('input:checked')?.focus();
  }
}

// ---- search dialog ---------------------------------------------------------------------------
let results = [];
let selected = 0;
let shownQuery = null;    // the query the list currently shows (input is debounced)

function openSearch() {
  if (ui.search.open) { ui.searchInput.select(); return; }
  closeNav();
  togglePrefs(false);
  ui.search.showModal();
  ui.searchInput.select();
  runSearch();
}

function resultLink(i, href, title, where, snip) {
  return `<a class="result" id="sr-${i}" role="option" aria-selected="${i === selected}" href="#${esc(href)}">
    <b>${esc(title)}</b><span class="where">${where}</span>${snip ? `<span class="snip">${snip}</span>` : ''}</a>`;
}

function runSearch() {
  const q = ui.searchInput.value.trim();
  shownQuery = q;
  selected = 0;
  if (q.length < 2) {
    const recent = reading.recent();
    results = recent.map(m => m.id);
    ui.results.innerHTML = recent.length
      ? `<p class="results-label">Recently read</p>${recent.map((m, i) => resultLink(i, m.id, m.title, esc(`${trackById.get(m.track).name}, ${unitLabel(m)}`))).join('')}`
      : '<p class="results-empty">Search every module: headings, explanations, tables, diagrams and practice questions.</p>';
  } else {
    const hits = search.query(q);
    results = hits.map(s => s.anchor || s.m.id);
    ui.results.innerHTML = hits.length
      ? hits.map((s, i) => resultLink(i, s.anchor || s.m.id, s.m.title,
          `${esc(trackById.get(s.m.track).name)}${s.anchor ? `, ${esc(s.heading)}` : ''}`, search.snippet(s, q))).join('')
      : `<p class="results-empty">Nothing matches “${esc(q)}”. Try fewer or different words.</p>`;
  }
  markSelected();
}

function markSelected() {
  const links = $$('.result', ui.results);
  links.forEach((a, i) => a.setAttribute('aria-selected', String(i === selected)));
  if (links[selected]) {
    ui.searchInput.setAttribute('aria-activedescendant', links[selected].id);
    links[selected].scrollIntoView({ block: 'nearest' });
  } else {
    ui.searchInput.removeAttribute('aria-activedescendant');
  }
}

function goTo(hash) {
  if (location.hash.slice(1) === hash) render(parseHash());  // same hash: no hashchange event fires
  else location.hash = hash;
}

// ---- events ----------------------------------------------------------------------------------
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (!el) {
    if (!ui.prefs.hidden && !e.target.closest('#prefs, #prefs-btn')) togglePrefs(false);
    return;
  }
  const m = state.route.view === 'module' ? modById.get(state.route.module) : null;
  switch (el.dataset.action) {
    case 'toggle-track': {
      const id = el.dataset.track;
      state.openTracks.has(id) ? state.openTracks.delete(id) : state.openTracks.add(id);
      const open = state.openTracks.has(id);
      el.setAttribute('aria-expanded', String(open));
      document.getElementById(`nav-${id}`).hidden = !open;
      break;
    }
    case 'toggle-done': if (m) setDone(m.id, !progress.has(m.id)); break;
    case 'done-next': {
      if (!m) break;
      if (!progress.has(m.id)) progress.set(m.id, true);
      const next = MODS[MODS.indexOf(m) + 1];
      if (next) location.hash = next.id; else render(state.route);
      break;
    }
    case 'reveal': {
      const qs = $$('#main details.q');
      const open = !qs.every(d => d.open);
      qs.forEach(d => { d.open = open; });
      syncRevealButtons($('#main'));
      break;
    }
    case 'copy': copyCode(el); break;
    case 'zoom': openZoom(el.closest('figure')); break;
    case 'close-zoom': ui.zoom.close(); break;
    case 'close-nav': closeNav(); ui.menuBtn.focus(); break;
  }
});

// Keep "Reveal all answers" honest when questions are opened one by one.
document.addEventListener('toggle', e => {
  if (e.target.matches && e.target.matches('#main details.q')) syncRevealButtons($('#main'));
}, true);

// Same-module section links scroll without re-rendering.
window.addEventListener('hashchange', () => {
  const route = parseHash();
  const cur = state.route;
  if (route.view === 'module' && cur.view === 'module' && route.module === cur.module && route.anchor) {
    const target = document.getElementById(route.anchor);
    if (target) {
      openAncestors(target);
      target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      state.route = route;
      closeNav();
      return;
    }
  }
  render(route);
});

window.addEventListener('scroll', onScroll, { passive: true });
window.addEventListener('resize', onScroll);

ui.menuBtn.addEventListener('click', () => (document.body.classList.contains('nav-open') ? closeNav() : openNav()));
ui.scrim.addEventListener('click', closeNav);
ui.prefsBtn.addEventListener('click', () => togglePrefs());
ui.prefs.addEventListener('change', e => { if (e.target.name) prefs.set(e.target.name, e.target.value); });
$('#search-btn').addEventListener('click', openSearch);

ui.searchInput.addEventListener('input', debounce(runSearch, 90));
ui.searchInput.addEventListener('keydown', e => {
  if (/^(ArrowDown|ArrowUp|Enter)$/.test(e.key) && ui.searchInput.value.trim() !== shownQuery) runSearch();
  const n = $$('.result', ui.results).length;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (n) { selected = (selected + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; markSelected(); }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (results[selected]) { ui.search.close(); goTo(results[selected]); }
  }
});
ui.results.addEventListener('click', e => {
  const a = e.target.closest('.result');
  if (!a) return;
  e.preventDefault();
  ui.search.close();
  goTo(a.getAttribute('href').slice(1));
});
for (const dlg of [ui.search, ui.zoom]) {
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });   // click on the backdrop
}

document.addEventListener('keydown', e => {
  const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]');
  if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); openSearch(); return; }
  if (e.key === 'Escape') {
    if (!ui.prefs.hidden) { togglePrefs(false); ui.prefsBtn.focus(); }
    if (document.body.classList.contains('nav-open')) { closeNav(); ui.menuBtn.focus(); }
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey || ui.search.open || ui.zoom.open) return;
  if (e.key === '/') { e.preventDefault(); openSearch(); }
  else if (e.key === '[') goRelative(-1);
  else if (e.key === ']') goRelative(1);
});

// ---- start -----------------------------------------------------------------------------------
try {
  if (!MODS.length) throw new Error('This build contains no modules.');
  prefs.apply();
  render(parseHash());
} catch (err) {
  console.error(err);
  ui.main.innerHTML = errorView(err);
}
