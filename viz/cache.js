// An application, a small cache and a database. Shows hits and misses, TTL expiry, eviction by LRU, LFU or FIFO, and
// a cached copy going stale when the database changes. One read is one second of the simulated clock.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const KEYS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
export const HIT_MS = 1, DB_MS = 50; // example times: every read asks the cache, a miss also asks the database
export const BATCH = 40;
export const PATTERNS = { popular: 'Popular', scan: 'Scan', loop: 'Loop', shift: 'Shift' };
const POLICIES = { lru: 'LRU', lfu: 'LFU', fifo: 'FIFO' };
// How long each leg of a read takes on screen, in seconds. Not to scale.
const LEG = { ask: 0.6, hit: 0.6, miss: 0.5, query: 0.9, reply: 0.9 };

/** A small seeded generator, so that every run of a pattern reads the same keys. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The key that read number i of a pattern asks for. r is the next random number. */
function patternKey(pattern, i, r) {
  if (pattern === 'loop') return KEYS[i % 5];
  if (pattern === 'shift') return i < 12 ? KEYS[i % 2] : KEYS[2 + (i - 12) % 3];
  if (pattern === 'scan') return i % 10 < 4 ? KEYS[i % 2] : KEYS[2 + (i % 10) - 4];
  if (r < 0.4) return 'A';
  if (r < 0.65) return 'B';
  if (r < 0.75) return 'C';
  return KEYS[3 + Math.floor((r - 0.75) / 0.05)];
}

const list = keys => keys.length < 2 ? keys.join('') : `${keys.slice(0, -1).join(', ')} and ${keys.at(-1)}`;

/** The simulation, with no drawing. say(text, kind) receives the story. */
export class CacheSim {
  constructor({ policy = 'lru', capacity = 4, ttl = 0, pattern = 'popular', seed = 1 } = {}, say = () => {}) {
    Object.assign(this, { policy, capacity, ttl, pattern, speak: say });
    this.rand = random(seed);
    this.entries = new Map();          // key -> { version, stored, used, last, hits }
    this.db = Object.fromEntries(KEYS.map(k => [k, 1]));
    this.clock = 0;                    // simulated seconds
    this.order = 0;                    // counts uses, so that "least recent" never ties
    this.position = 0;                 // how far into the access pattern
    this.request = null;               // the read on its way
    this.answer = null;                // the last finished read
    this.stats = { reads: 0, hits: 0, ms: 0, queries: 0, evictions: 0, expired: 0, stale: 0 };
    this.quiet = false;
  }

  say(text, kind = '') { if (!this.quiet) this.speak(text, kind); }
  get busy() { return this.request !== null; }
  expired(e) { return this.ttl > 0 && this.clock >= e.stored + this.ttl; }
  get ratio() { return this.stats.reads ? this.stats.hits / this.stats.reads : null; }
  get average() { return this.stats.reads ? this.stats.ms / this.stats.reads : null; }

  /** The key the policy would remove next, from the copies in the cache. */
  victim() {
    const rank = { lru: e => [e.last], fifo: e => [e.order], lfu: e => [e.hits, e.last] }[this.policy];
    const older = (a, b) => { const x = rank(a[1]), y = rank(b[1]); return x[0] - y[0] || (x[1] ?? 0) - (y[1] ?? 0); };
    return [...this.entries].sort(older)[0]?.[0];
  }

  /** Starts a read. Only one is on its way at a time. */
  read(key) {
    if (this.busy || !(key in this.db)) return false;
    this.clock++;
    this.request = { key, stage: 'ask', p: 0 };
    this.say(`The app asks the cache for ${key}.`);
    return true;
  }

  nextKey() {
    const r = this.pattern === 'popular' ? this.rand() : 0;
    return patternKey(this.pattern, this.position++, r);
  }

  /** The next read of the access pattern. */
  next() { return !this.busy && this.read(this.nextKey()); }

  tick(dt) {
    const r = this.request;
    if (!r) return false;
    r.p += dt / LEG[r.stage];
    if (r.p < 1) return false;
    this[r.stage](r);
    return true;
  }

  go(r, stage) { r.stage = stage; r.p = 0; }

  // What happens at the end of each leg.
  ask(r) {
    const e = this.entries.get(r.key);
    if (e && !this.expired(e)) {
      e.last = ++this.order;
      e.used = this.clock;
      e.hits++;
      r.version = e.version;
      this.say(`Hit: the cache has ${r.key} v${e.version} and sends it back.`, 'ok');
      this.go(r, 'hit');
      return;
    }
    if (e) {
      this.entries.delete(r.key);
      this.stats.expired++;
      this.say(`The copy of ${r.key} is past its ${this.ttl} s time to live. The cache drops it: a miss.`, 'bad');
    } else this.say(`Miss: ${r.key} is not in the cache.`);
    this.go(r, 'miss');
  }

  miss(r) {
    this.say(`The app now has to ask the database for ${r.key}.`);
    this.go(r, 'query');
  }

  query(r) {
    r.version = this.db[r.key];
    this.stats.queries++;
    this.say(`The database reads ${r.key} v${r.version} and sends it back.`);
    this.go(r, 'reply');
  }

  hit(r) {
    this.stats.hits++;
    const old = r.version < this.db[r.key];
    this.finish(r, HIT_MS);
    this.say(`The app gets ${r.key} v${r.version} after ${HIT_MS} ms.${old ? ` It is stale: the database has v${this.db[r.key]}.` : ''}`, old ? 'bad' : 'ok');
  }

  reply(r) {
    const old = r.version < this.db[r.key];
    const room = this.store(r.key, r.version);
    this.finish(r, HIT_MS + DB_MS);
    this.say(`The app gets ${r.key} v${r.version} after ${HIT_MS + DB_MS} ms and puts a copy in the cache.${room}${old ? ` The database changed while the answer was on its way, so both the answer and the copy are stale: it now has v${this.db[r.key]}.` : ''}`, old ? 'bad' : 'ok');
  }

  finish(r, ms) {
    this.stats.reads++;
    this.stats.ms += ms;
    if (r.version < this.db[r.key]) this.stats.stale++;
    this.answer = { key: r.key, version: r.version, ms };
    this.request = null;
  }

  /** Puts a copy in the cache. Returns a sentence about what had to leave, if anything. */
  store(key, version) {
    let room = '';
    if (this.entries.size >= this.capacity) {
      const dead = [...this.entries].filter(([, e]) => this.expired(e)).map(([k]) => k);
      if (dead.length) {
        for (const k of dead) this.entries.delete(k);
        this.stats.expired += dead.length;
        room = ` ${list(dead)} had expired, so there is room without evicting a live copy.`;
      } else {
        const out = this.victim(), e = this.entries.get(out);
        const tied = [...this.entries.values()].filter(x => x.hits === e.hits).length > 1;
        const why = {
          lru: 'the one used longest ago',
          fifo: 'the one stored longest ago',
          lfu: `used the fewest times since it was stored (${e.hits})${tied ? ', and the longest ago among those' : ''}`,
        }[this.policy];
        this.entries.delete(out);
        this.stats.evictions++;
        room = ` The cache was full, so ${POLICIES[this.policy]} evicted ${out}, ${why}.`;
      }
    }
    const n = ++this.order;
    this.entries.set(key, { version, stored: this.clock, order: n, last: n, used: this.clock, hits: 1 });
    return room;
  }

  /** Changes a value in the database. Nobody tells the cache. */
  change(key) {
    const version = ++this.db[key], e = this.entries.get(key), r = this.request?.key === key ? this.request : null;
    const until = this.ttl ? 'expires or is evicted' : 'is evicted (there is no time to live)';
    let after;
    if (r?.stage === 'reply') after = `An answer with v${r.version} is already on its way to the app, which will cache it.`;
    else if (r?.stage === 'hit') after = `A hit with v${r.version} is already on its way to the app, and the cache keeps that old copy.`;
    else if (r && !(e && !this.expired(e))) after = `The read now on its way has not reached the database yet, so it will fetch v${version}.`;
    else if (e && !this.expired(e)) after = `The cache still holds v${e.version} and is not told, so reads get the old value until that copy ${until}.`;
    else if (e) after = `The cached v${e.version} has expired, so the next read of ${key} fetches v${version}.`;
    else after = `The cache has no copy, so it has nothing stale to give.`;
    this.say(`${key} changes in the database to v${version}. ${after}`, 'bad');
    return true;
  }

  /** Lets time pass with no reads. */
  wait(seconds = 10) {
    const before = new Set([...this.entries].filter(([, e]) => this.expired(e)).map(([k]) => k));
    this.clock += seconds;
    const now = [...this.entries].filter(([k, e]) => this.expired(e) && !before.has(k)).map(([k]) => k);
    const what = !this.ttl ? 'There is no time to live, so nothing expires.'
      : now.length ? `The ${now.length === 1 ? 'copy' : 'copies'} of ${list(now)} expired. Expired copies stay in their slots until something touches them.`
      : 'No copy expired just now.';
    this.say(`${seconds} s pass. ${what}`, now.length ? 'bad' : '');
    return true;
  }

  /** Runs many reads of the pattern at once and reports only the totals. */
  run(count = BATCH) {
    if (this.busy) return false;
    const before = { ...this.stats };
    this.quiet = true;
    for (let i = 0; i < count; i++) {
      this.next();
      while (this.busy) this.tick(1);
    }
    this.quiet = false;
    const d = Object.fromEntries(Object.entries(this.stats).map(([k, v]) => [k, v - before[k]]));
    const held = [...this.entries.keys()].sort();
    this.say(`${count} reads of the ${PATTERNS[this.pattern]} pattern: ${d.hits} hits, ${count - d.hits} misses (${Math.round(d.hits / count * 100)}% hits), ${(d.ms / count).toFixed(1)} ms on average, ${d.evictions} evictions, ${d.expired} expired, ${d.stale} stale answers. The cache ends with ${list(held)}.`, d.hits * 2 >= count ? 'ok' : 'bad');
    return true;
  }
}

class CacheViz extends Viz {
  heading = 'A small cache in front of a database';
  intro = 'Press a key to read it, then press it again. Each read moves the simulated clock on by 1 s.';
  settings = { policy: 'lru', capacity: 4, ttl: 0, pattern: 'popular' };

  controls() {
    const set = (name, label, options) => this.choice(label, options, this.settings[name], v => { this.settings[name] = v; this.reset(); });
    this.keys = KEYS.map(k => h('button', { type: 'button', class: 'viz-btn', style: 'min-width: 0', 'aria-label': `Read key ${k}`, onclick: () => this.act(() => this.sim.read(k)) }, k));
    return [
      h('div', { style: 'flex: 1 1 100%' },
        h('p', { class: 'viz-label', style: 'margin: 0 0 .35rem' }, `Read a key. Example times: a hit ${HIT_MS} ms, a miss ${HIT_MS + DB_MS} ms.`),
        h('div', { style: 'display: grid; gap: .4rem; grid-template-columns: repeat(auto-fit, minmax(2.75rem, 1fr))' }, this.keys)),
      set('policy', 'Evict by', Object.entries(POLICIES)),
      set('capacity', 'Slots', [[3, '3'], [4, '4'], [5, '5']]),
      set('ttl', 'TTL', [[0, 'Off'], [10, '10 s'], [30, '30 s']]),
      set('pattern', 'Pattern', Object.entries(PATTERNS)),
    ];
  }

  nodes() {
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) }, text);
    const card = (name, ...inside) => h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, name), inside);
    this.slots = h('div', { style: 'display: grid; gap: .3rem; margin-top: .4rem' });
    this.cacheNote = h('p', { class: 'viz-label' });
    this.got = h('strong', {});
    this.ratioText = h('p', { class: 'viz-label' });
    this.avgText = h('p', { class: 'viz-label' });
    this.runBtn = button(`Run ${BATCH}`, () => this.sim.run());
    this.runBtn.setAttribute('aria-label', `Run ${BATCH} reads of the pattern at once`);
    this.queries = h('strong', {});
    this.changeBtn = button('Change A', () => this.sim.change(this.lastKey));
    this.el = {
      cache: card('Cache', this.slots, this.cacheNote),
      app: card('App', h('p', { class: 'viz-label' }, 'Last answer'), this.got, this.ratioText, this.avgText,
        h('div', { class: 'viz-buttons', style: 'flex-wrap: wrap' }, this.runBtn, button('Wait 10 s', () => this.sim.wait()))),
      db: card('Database', h('p', { class: 'viz-label' }, 'Queries answered'), this.queries, h('div', { class: 'viz-buttons' }, this.changeBtn)),
    };
    return [this.el.cache, this.el.app, this.el.db];
  }

  init() {
    this.sim = new CacheSim(this.settings, (text, kind) => this.log(text, kind));
    this.lastKey = 'A';
  }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() { return this.sim.next(); }

  render() {
    const { sim, el } = this;
    if (!el) return;
    const r = sim.request;
    this.lastKey = r?.key ?? sim.answer?.key ?? 'A';
    for (const b of [...this.keys, this.runBtn]) b.setAttribute('aria-disabled', sim.busy);
    this.changeBtn.textContent = `Change ${this.lastKey}`;

    const full = sim.entries.size >= sim.capacity;
    const dead = [...sim.entries].find(([, e]) => sim.expired(e))?.[0];
    const out = full ? dead ?? sim.victim() : null;
    const rows = [...sim.entries].map(([key, e]) => {
      const expired = sim.expired(e), old = e.version < sim.db[key];
      const age = { lru: `used ${sim.clock - e.used} s ago`, fifo: `stored ${sim.clock - e.stored} s ago`, lfu: `used ${e.hits}×` }[sim.policy];
      const left = sim.ttl ? (expired ? ', expired' : `, ${e.stored + sim.ttl - sim.clock} s left`) : '';
      return { key, main: `${key} v${e.version}${old ? ' stale' : ''}`, sub: age + left, bad: old || expired, out: key === out, here: r?.key === key };
    });
    while (rows.length < sim.capacity) rows.push({ main: 'empty', sub: '\u00a0' });
    const drawn = JSON.stringify(rows);
    if (drawn !== this.drawn) {
      this.drawn = drawn;
      this.slots.replaceChildren(...rows.map(x => h('div', { style: `padding: .2rem .4rem; border-radius: 5px; border: 1px ${x.out ? 'dashed var(--bad)' : `solid var(${x.here ? '--here' : '--line'})`}` },
        h('div', { style: `font-weight: 600; font-family: var(--mono, monospace); color: var(${x.bad ? '--bad' : x.key ? '--strong' : '--muted'})` }, x.main),
        h('div', { style: 'font-size: .75rem; color: var(--muted)' }, x.sub))));
    }
    this.cacheNote.textContent = full ? 'Dashed: next to go' : `${sim.entries.size} of ${sim.capacity} slots used`;

    const a = sim.answer;
    this.got.textContent = a ? `${a.key} v${a.version}` : 'Nothing yet';
    this.ratioText.textContent = sim.ratio === null ? 'Hit ratio: none yet' : `Hits ${sim.stats.hits} of ${sim.stats.reads} (${Math.round(sim.ratio * 100)}%)`;
    this.avgText.textContent = sim.average === null ? 'Average: none yet' : `Average ${sim.average.toFixed(1)} ms`;
    this.queries.textContent = String(sim.stats.queries);
    el.cache.dataset.state = r && (r.stage === 'ask' || r.stage === 'hit') ? 'here' : '';
    el.db.dataset.state = r?.stage === 'query' ? 'here' : '';

    const { app, cache, db } = el;
    const m = r && {
      ask: { a: app, b: cache, text: `Get ${r.key}`, kind: 'ask' },
      hit: { a: cache, b: app, text: `${r.key} v${r.version}`, kind: 'answer' },
      miss: { a: cache, b: app, text: 'Miss', kind: 'bad' },
      query: { a: app, b: db, text: `Get ${r.key}`, kind: 'ask' },
      reply: { a: db, b: app, text: `${r.key} v${r.version}`, kind: 'answer' },
    }[r.stage];
    this.draw([{ a: app, b: cache }, { a: app, b: db }], m ? [{ ...m, t: r.p }] : []);
  }
}
define('cache', CacheViz);
