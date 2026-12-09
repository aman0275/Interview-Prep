// Data model (tracks and modules, embedded at build time) and the reader's saved state.
// Everything saved lives in this browser's localStorage; every read and write tolerates it being
// unavailable (private mode, sandboxed frames), so the site keeps working in memory.

const DATA = (() => {
  try { return JSON.parse($('#data').textContent); } catch (e) { return null; }
})();
const TRACKS = DATA ? DATA.tracks : [];
const MODS = DATA ? DATA.modules : [];
const STATS = DATA ? DATA.stats : {};
const trackById = new Map(TRACKS.map(t => [t.id, t]));
const modById = new Map(MODS.map(m => [m.id, m]));

const modsOf = trackId => MODS.filter(m => m.track === trackId);
const groupsOf = trackId => [...new Set(modsOf(trackId).map(m => m.group))].sort((a, b) => a - b);
const groupName = (track, g) => track.groups[g] || '';
const unitLabel = m => `${trackById.get(m.track).unit} ${m.group}`;
const trackHours = trackId => Math.max(1, Math.round(modsOf(trackId).reduce((s, m) => s + m.mins, 0) / 60));

// Saved keys. sswe-progress-v1 predates this layout and must keep its format: a JSON array of module ids.
const KEYS = { done: 'sswe-progress-v1', prefs: 'sswe-prefs-v1', last: 'sswe-last-v1', recent: 'sswe-recent-v1' };
const storage = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* keep working in memory */ }
  },
};
const asList = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

const progress = {
  done: new Set(asList(storage.get(KEYS.done, []))),
  has(id) { return this.done.has(id); },
  set(id, on) {
    on ? this.done.add(id) : this.done.delete(id);
    storage.set(KEYS.done, [...this.done]);
  },
  countIn(mods) { return mods.reduce((n, m) => n + (this.done.has(m.id) ? 1 : 0), 0); },
  // First unfinished module of a track, in reading order; null when the track is complete.
  nextIn(trackId) { return modsOf(trackId).find(m => !this.done.has(m.id)) || null; },
};

const prefs = {
  value: { scheme: 'system', size: 'm', ...storage.get(KEYS.prefs, {}) },
  set(key, v) {
    this.value[key] = v;
    storage.set(KEYS.prefs, this.value);
    this.apply();
  },
  apply() {
    const root = document.documentElement;
    const { scheme, size } = this.value;
    if (['light', 'paper', 'dark'].includes(scheme)) root.dataset.scheme = scheme; else delete root.dataset.scheme;
    if (['s', 'l'].includes(size)) root.dataset.size = size; else delete root.dataset.size;
  },
};

// Where the reader was: the module and the section heading last in view.
const reading = {
  last() {
    const v = storage.get(KEYS.last, null);
    if (!v || !modById.has(v.module)) return null;
    return { module: modById.get(v.module), anchor: typeof v.anchor === 'string' ? v.anchor : '', heading: typeof v.heading === 'string' ? v.heading : '' };
  },
  setLast(moduleId, anchor = '', heading = '') { storage.set(KEYS.last, { module: moduleId, anchor, heading }); },
  recent() { return asList(storage.get(KEYS.recent, [])).filter(id => modById.has(id)).map(id => modById.get(id)); },
  visit(moduleId) {
    const list = [moduleId, ...asList(storage.get(KEYS.recent, [])).filter(id => id !== moduleId)].slice(0, 6);
    storage.set(KEYS.recent, list);
  },
};
