// HTML for each view. Pure functions of the data and saved progress: no event handling here.
// Every value from the data goes through esc() before it joins markup.

const FOOTER = `<footer class="site-foot">
  <p>Written from your own knowledge base, current documentation and public system design curricula
  (AlgoMaster's roadmaps, the awesome-system-design-resources list, DDIA and the classic papers). Diagrams are original.</p>
  <p>Progress and reading settings are saved in this browser only. Updated 9 December 2026.</p>
</footer>`;

const LEGEND = [
  ['k-say', 'Say it in 30 seconds or 2 minutes', 'The answer to speak out loud, sized for the time you will get.'],
  ['k-story', 'From your work', 'Where this showed up in your own projects: the story to tell.'],
  ['k-rule', 'Rule of thumb', 'The default to reach for, and when it stops being right.'],
  ['k-analogy', 'Analogy', 'A picture that makes the mechanism stick.'],
  ['k-real', 'In the wild', 'How a real company met this problem, and what it chose.'],
  ['k-ladder', 'Bad, good, great', 'Solutions in the order to present them: start simple, then improve.'],
  ['k-recap', 'Remember this', 'The few lines to keep in your head after the module.'],
  ['k-trap', 'Trap', 'The mistake interviewers listen for.'],
  ['k-q', 'Practice questions', 'Scenarios with hidden answers. Answer first, then open.'],
];

// ---- sidebar ---------------------------------------------------------------------------------
function navView(route, openTracks) {
  const activeModule = route.view === 'module' ? route.module : null;
  const tracks = TRACKS.map(t => {
    const ms = modsOf(t.id);
    const open = openTracks.has(t.id);
    const groups = groupsOf(t.id).map(g => `
      <p class="nav-group"><b>${esc(t.unit)} ${g}</b> ${esc(groupName(t, g))}</p>
      <ul class="nav-list">${ms.filter(m => m.group === g).map(m => `
        <li><a class="nav-mod${progress.has(m.id) ? ' is-done' : ''}" href="#${esc(m.id)}"${m.id === activeModule ? ' aria-current="page"' : ''}>${esc(m.title)}</a></li>`).join('')}
      </ul>`).join('');
    return `<section class="nav-track">
      <button class="nav-track-btn" type="button" data-action="toggle-track" data-track="${esc(t.id)}" aria-expanded="${open}" aria-controls="nav-${esc(t.id)}">
        ${icon('chevron')}<span class="name">${esc(t.name)}</span><span class="count" aria-label="${progress.countIn(ms)} of ${ms.length} done">${progress.countIn(ms)}/${ms.length}</span>
      </button>
      <div class="nav-track-body" id="nav-${esc(t.id)}"${open ? '' : ' hidden'}>
        <a class="nav-overview" href="#track-${esc(t.id)}"${route.view === 'track' && route.track === t.id ? ' aria-current="page"' : ''}>Track overview</a>
        ${groups}
      </div>
    </section>`;
  }).join('');
  return `<div class="nav-head">
      <a class="nav-home" href="#overview"${route.view === 'home' ? ' aria-current="page"' : ''}>${icon('home')}Overview</a>
      <button class="icon-btn nav-close" type="button" data-action="close-nav" aria-label="Close navigation">${icon('close')}</button>
    </div>
    ${tracks}
    <p class="nav-foot">Press <kbd>/</kbd> to search, <kbd>[</kbd> and <kbd>]</kbd> for the previous and next module.</p>`;
}

// ---- overview --------------------------------------------------------------------------------
function stopsLine(ms, next) {
  return `<div class="line" aria-hidden="true">${ms.map(m =>
    `<span class="stop${progress.has(m.id) ? ' done' : ''}${next && next.id === m.id ? ' next' : ''}"></span>`).join('')}</div>`;
}

function trackRow(t) {
  const ms = modsOf(t.id);
  const done = progress.countIn(ms);
  const next = progress.nextIn(t.id);
  const units = groupsOf(t.id).length;
  return `<article class="track-row">
    <div>
      <h3><a href="#track-${esc(t.id)}">${esc(t.name)}</a></h3>
      <p>${esc(t.blurb)}</p>
      <p class="meta">${plural(ms.length, 'module')} over ${plural(units, t.unit.toLowerCase())}, about ${trackHours(t.id)} hours</p>
    </div>
    <div class="track-row-side">
      ${stopsLine(ms, next)}
      <div class="prog"><span><b>${done}</b> of ${ms.length} done</span>
        ${next ? `<a class="link-arrow" href="#${esc(next.id)}">${done ? `Continue: ${esc(next.short)}` : 'Start the track'}${icon('arrowR')}</a>` : '<span>Track complete</span>'}
      </div>
    </div>
  </article>`;
}

function homeView() {
  const last = reading.last();
  const resume = last
    ? `<a class="resume" href="#${esc(last.anchor || last.module.id)}">
        <span class="resume-k">Pick up where you left off</span>
        <span class="resume-t">${esc(last.module.title)}</span>
        <span class="resume-s">${esc(trackById.get(last.module.track).name)}, ${esc(unitLabel(last.module))}${last.heading ? `: ${esc(last.heading)}` : ''}</span>
        ${icon('arrowR')}</a>`
    : `<a class="resume" href="#${esc(MODS[0].id)}">
        <span class="resume-k">New here</span>
        <span class="resume-t">${esc(MODS[0].title)}</span>
        <span class="resume-s">How the programme works and how to use it</span>
        ${icon('arrowR')}</a>`;
  return `<div class="page page-home">
    <header class="home-head">
      <div>
        <h1 tabindex="-1">Senior engineer interview programme</h1>
        <p class="lede">${plural(STATS.tracks, 'track')}, ${STATS.modules} modules, ${STATS.scenarios} practice questions, about ${STATS.hours} hours of reading. Every topic ends with words you can say out loud.</p>
      </div>
      ${resume}
    </header>
    <section class="tracks" aria-labelledby="tracks-h">
      <h2 class="section-title" id="tracks-h">Tracks</h2>
      ${TRACKS.map(trackRow).join('')}
    </section>
    <section aria-labelledby="legend-h">
      <h2 class="section-title" id="legend-h">How every module reads</h2>
      <div class="legend-grid">${LEGEND.map(([k, title, text]) => `<div class="legend-item ${k}"><b>${esc(title)}</b><p>${esc(text)}</p></div>`).join('')}</div>
      <ul class="shortcuts">
        <li><kbd>/</kbd> search everything</li>
        <li><kbd>[</kbd> <kbd>]</kbd> previous and next module</li>
        <li>The Aa button in the top bar sets theme and text size</li>
      </ul>
    </section>
    ${FOOTER}
  </div>`;
}

// ---- track -----------------------------------------------------------------------------------
function trackView(t) {
  const ms = modsOf(t.id);
  const done = progress.countIn(ms);
  const next = progress.nextIn(t.id);
  const pct = Math.round((done / ms.length) * 100);
  const groups = groupsOf(t.id).map(g => {
    const gm = ms.filter(m => m.group === g);
    const allDone = gm.every(m => progress.has(m.id));
    return `<li class="route-group${allDone ? ' is-done' : ''}">
      <div class="route-node" aria-hidden="true">${g}</div>
      <div class="route-body">
        <h2><span class="route-unit">${esc(t.unit)} ${g}</span>${esc(groupName(t, g))}</h2>
        <ul class="stops">${gm.map(m => {
          const isDone = progress.has(m.id);
          const isNext = next && next.id === m.id;
          return `<li><a class="stop-link${isDone ? ' is-done' : ''}${isNext ? ' is-next' : ''}" href="#${esc(m.id)}">
            <span class="stop-title">${esc(m.title)}</span>
            <span class="stop-meta">${m.mins} min${m.scenarios ? `, ${plural(m.scenarios, 'question')}` : ''}</span>
            ${isDone ? '<span class="stop-tag">Done</span>' : isNext ? '<span class="stop-tag">Up next</span>' : ''}
          </a></li>`;
        }).join('')}</ul>
      </div>
    </li>`;
  }).join('');
  return `<div class="page page-track">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="#overview">Overview</a><span aria-hidden="true">/</span><span>${esc(t.name)}</span></nav>
    <header class="track-head">
      <div><h1 tabindex="-1">${esc(t.name)}</h1><p class="lede">${esc(t.blurb)}</p></div>
      <dl class="stats">
        <div><dt>Modules</dt><dd>${ms.length}</dd></div>
        <div><dt>Reading</dt><dd>${trackHours(t.id)} h</dd></div>
        <div><dt>Questions</dt><dd>${ms.reduce((s, m) => s + m.scenarios, 0)}</dd></div>
      </dl>
    </header>
    <div class="track-actions">
      ${next ? `<a class="btn btn-primary" href="#${esc(next.id)}">${done ? `Continue: ${esc(next.short)}` : 'Start the track'}${icon('arrowR')}</a>` : '<span class="btn" aria-disabled="true">Track complete</span>'}
      <div class="meter" role="progressbar" aria-label="Track progress" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      <span class="prog"><span><b>${done}</b> of ${ms.length} done</span></span>
    </div>
    <ol class="route">${groups}</ol>
    ${FOOTER}
  </div>`;
}

// ---- module ----------------------------------------------------------------------------------
// Headings for "On this page": h3s nest under the h2 before them. Only top-level headings count.
function tocList(body) {
  const items = [];
  for (const h of body.querySelectorAll(':scope > h2, :scope > h3')) {
    const entry = { id: h.id, text: h.dataset.title || h.textContent.trim(), children: [] };
    if (h.tagName === 'H3' && items.length) items[items.length - 1].children.push(entry);
    else items.push(entry);
  }
  if (items.length < 2) return '';
  const link = e => `<a href="#${esc(e.id)}" data-toc="${esc(e.id)}">${esc(e.text)}</a>`;
  return `<ol class="toc-list">${items.map(e => `<li data-branch="${esc(e.id)}">${link(e)}${e.children.length ? `<ol>${e.children.map(c => `<li>${link(c)}</li>`).join('')}</ol>` : ''}</li>`).join('')}</ol>`;
}

function moduleActions(m) {
  const done = progress.has(m.id);
  return `<div class="article-actions">
    <button class="btn" type="button" data-action="toggle-done" aria-pressed="${done}">${icon(done ? 'check' : 'circle')}<span>${done ? 'Done' : 'Mark as done'}</span></button>
    ${m.scenarios ? `<button class="btn" type="button" data-action="reveal">${icon('eye')}<span>Reveal all answers</span></button>` : ''}
  </div>`;
}

function moduleHead(m, toc) {
  const t = trackById.get(m.track);
  return `<header class="article-head">
    <nav class="crumbs" aria-label="Breadcrumb">
      <a href="#track-${esc(t.id)}">${esc(t.name)}</a><span aria-hidden="true">/</span>
      <span>${esc(unitLabel(m))}: ${esc(groupName(t, m.group))}</span>
    </nav>
    <h1 tabindex="-1">${esc(m.title)}</h1>
    <div class="article-meta">
      <span>${icon('clock')}${m.mins} min read</span>
      ${m.scenarios ? `<span>${icon('question')}${plural(m.scenarios, 'practice question')}</span>` : ''}
    </div>
    ${moduleActions(m)}
    ${toc ? `<details class="toc-inline"><summary>${icon('chevron')}On this page</summary>${toc}</details>` : ''}
  </header>`;
}

function moduleFoot(m) {
  const i = MODS.indexOf(m);
  const prev = MODS[i - 1];
  const next = MODS[i + 1];
  const label = x => (x.track !== m.track ? `${trackById.get(x.track).name}: ` : '') + x.title;
  const done = progress.has(m.id);
  return `<footer class="article-foot">
    ${next ? `<div class="finish"><p>${done ? 'Done. Next up' : 'Finished? Next up'}: <b>${esc(next.title)}</b></p>
      <button class="btn btn-primary" type="button" data-action="done-next">${done ? 'Continue' : 'Mark as done and continue'}${icon('arrowR')}</button></div>`
      : `<div class="finish"><p><b>This is the last module of the programme.</b></p>
      <button class="btn" type="button" data-action="toggle-done" aria-pressed="${done}">${icon(done ? 'check' : 'circle')}<span>${done ? 'Done' : 'Mark as done'}</span></button></div>`}
    <nav class="pager" aria-label="Previous and next module">
      ${prev ? `<a class="prev" href="#${esc(prev.id)}" rel="prev"><small>${icon('arrowL')}Previous</small>${esc(label(prev))}</a>` : '<span></span>'}
      ${next ? `<a class="next" href="#${esc(next.id)}" rel="next"><small>Next${icon('arrowR')}</small>${esc(label(next))}</a>` : ''}
    </nav>
  </footer>`;
}

function tocRail(m, toc) {
  return `<aside class="toc" aria-label="On this page">
    ${toc ? `<p class="toc-title">On this page</p>${toc}` : ''}
    ${moduleActions(m)}
  </aside>`;
}

// ---- fallbacks -------------------------------------------------------------------------------
function missingView(hash) {
  return `<div class="page empty">
    <h1 tabindex="-1">That page isn't here</h1>
    <p class="lede">Nothing matches “${esc(hash)}”. It may have been renamed when the programme was reorganised.</p>
    <p><a class="link-arrow" href="#overview">Go to the overview${icon('arrowR')}</a></p>
  </div>`;
}

function errorView(err) {
  return `<div class="page empty">
    <h1 tabindex="-1">Something went wrong</h1>
    <p class="lede">The page could not be shown. Reloading usually fixes it; your progress is safe.</p>
    <p><code>${esc(err && err.message ? err.message : err)}</code></p>
    <p><a class="link-arrow" href="#overview">Go to the overview${icon('arrowR')}</a></p>
  </div>`;
}
