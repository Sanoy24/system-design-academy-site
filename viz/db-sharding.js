// A router in front of two to five shards. Shows where keys go under range, hash mod N and fixed buckets, which
// queries touch one shard or all of them, a hot shard, and how many keys move when a shard is added.
// Times are examples and everything is deterministic.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const BUCKETS = 60;          // fixed logical shards, for the 'buckets' strategy
export const BATCH = 20;            // keys in one insert
export const SPACE = 1000;          // random order numbers are below this
const HOP = 300, SCALE = 500, MOST = 5, START = 2;

/** FNV-1a and a final mix, so that neighbouring numbers land far apart. */
export function hash(value) {
  let n = 2166136261;
  for (const c of String(value)) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
  n = Math.imul(n ^ (n >>> 16), 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35);
  return (n ^ (n >>> 16)) >>> 0;
}

const seeded = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

/** The simulation, with no drawing. strategy: 'range', 'mod' or 'buckets'. */
export class Sharding {
  constructor({ strategy = 'range', seed = 9 } = {}, say = () => {}) {
    this.strategy = strategy;
    this.speak = say;
    this.random = seeded(seed);
    this.said = 0;
    this.now = 0;
    this.messages = [];
    this.nextId = SPACE;       // the next increasing order number
    this.count = START;
    this.keys = new Set();
    while (this.keys.size < 60) this.keys.add(Math.floor(this.random() * SPACE));
    // Range: ranges[i] = { from, shard }, sorted by from. Each runs to the next one's from.
    this.ranges = [{ from: 0, shard: 0 }, { from: SPACE / 2, shard: 1 }];
    this.buckets = Array.from({ length: BUCKETS }, (_, i) => i % START);
    this.recent = [];          // shards that took the keys of the last insert
    this.asked = [];           // shards asked by the last query
  }

  say(text, kind = '') { this.said++; this.speak(text, kind); }

  get busy() { return this.messages.length > 0; }

  shardOf(key, count = this.count) {
    if (this.strategy === 'mod') return hash(key) % count;
    if (this.strategy === 'buckets') return this.buckets[hash(key) % BUCKETS];
    return this.ranges.findLast(r => key >= r.from).shard;
  }

  /** How many keys each shard holds. */
  loads() {
    const n = Array(this.count).fill(0);
    for (const k of this.keys) n[this.shardOf(k)]++;
    return n;
  }

  /** The text that says which keys a shard owns. */
  owns(i) {
    if (this.strategy === 'mod') return `hash mod ${this.count} = ${i}`;
    if (this.strategy === 'buckets') return `${this.buckets.filter(s => s === i).length} of ${BUCKETS} buckets`;
    return this.ranges.flatMap((r, k) => (r.shard === i ? [k + 1 < this.ranges.length ? `${r.from} to ${this.ranges[k + 1].from - 1}` : `${r.from} and up`] : [])).join(', ');
  }

  post(m, ms = HOP) { this.messages.push({ ...m, start: this.now, end: this.now + ms }); }

  /** kind: 'random' or 'rising' order numbers. */
  insert(kind = 'random') {
    if (this.busy) return false;
    const fresh = [];
    while (fresh.length < BATCH) {
      const k = kind === 'rising' ? this.nextId++ : Math.floor(this.random() * SPACE);
      if (!this.keys.has(k) && !fresh.includes(k)) fresh.push(k);
    }
    const groups = new Map();
    for (const k of fresh) groups.set(this.shardOf(k), [...(groups.get(this.shardOf(k)) ?? []), k]);
    this.recent = Array(this.count).fill(0);
    for (const [shard, keys] of groups) { this.recent[shard] = keys.length; this.post({ kind: 'insert', shard, keys }); }
    this.asked = [];
    this.say(kind === 'rising' ? `The router sends ${BATCH} new orders with increasing numbers, ${fresh[0]} to ${fresh.at(-1)}.` : `The router sends ${BATCH} new orders with random numbers.`);
    return true;
  }

  /** kind: 'one' (by key), 'span' (a range of keys) or 'other' (by a column that is not the shard key). */
  query(kind = 'one') {
    if (this.busy) return false;
    const sorted = [...this.keys].sort((a, b) => a - b);
    const at = Math.floor(this.random() * (sorted.length - 10));
    let shards, text;
    if (kind === 'one') {
      shards = [this.shardOf(sorted[at])];
      text = `Find order ${sorted[at]}`;
    } else if (kind === 'span') {
      const lo = sorted[at], hi = sorted[at + 9];
      // Only range sharding knows where a span of keys lives. The others must ask everyone.
      shards = this.strategy === 'range' ? [...new Set(this.ranges.filter((r, k) => r.from <= hi && (this.ranges[k + 1]?.from ?? Infinity) > lo).map(r => r.shard))] : [...Array(this.count).keys()];
      text = `Find orders ${lo} to ${hi}`;
    } else {
      shards = [...Array(this.count).keys()];
      text = 'Find the orders for one product';
    }
    this.asked = shards;
    this.recent = [];
    // Each shard usually answers in 10 ms. About one reply in ten is slow.
    const times = shards.map(() => (this.random() < 0.1 ? 100 : 10));
    const slowest = Math.max(...times);
    this.job = { left: shards.length, slowest, shards: shards.length, text };
    shards.forEach((shard, i) => this.post({ kind: 'ask', shard, ms: times[i] }, HOP * (times[i] === 100 ? 2.5 : 1)));
    this.say(shards.length === 1 ? `${text}: the router asks Shard ${shards[0] + 1} only.` : `${text}: the router must ask ${shards.length === this.count ? 'every shard' : `${shards.length} shards`}.`);
    return true;
  }

  add() {
    if (this.busy || this.count >= MOST) return false;
    const keys = [...this.keys];
    const before = new Map(keys.map(k => [k, this.shardOf(k)]));
    const fresh = this.count;
    if (this.strategy === 'buckets') {
      this.count++;
      // The new shard takes its fair number of buckets, one at a time from whoever has most.
      for (let i = 0; i < Math.floor(BUCKETS / this.count); i++) {
        const held = s => this.buckets.filter(x => x === s).length;
        const from = [...Array(fresh).keys()].reduce((a, b) => (held(b) > held(a) ? b : a));
        this.buckets[this.buckets.lastIndexOf(from)] = fresh;
      }
    } else if (this.strategy === 'range') {
      // Split the range that holds the most keys at its middle key.
      const sorted = keys.sort((a, b) => a - b);
      const parts = this.ranges.map((r, i) => sorted.filter(k => k >= r.from && k < (this.ranges[i + 1]?.from ?? Infinity)));
      const big = parts.reduce((best, p, i) => (p.length > parts[best].length ? i : best), 0);
      this.ranges.splice(big + 1, 0, { from: parts[big][Math.floor(parts[big].length / 2)], shard: fresh });
      this.count++;
    } else this.count++;
    const moved = [...this.keys].filter(k => this.shardOf(k) !== before.get(k));
    this.moved = moved.length;
    this.recent = [];
    this.asked = [];
    const stayed = moved.filter(k => this.shardOf(k) !== fresh).length;
    this.say(`Shard ${this.count} is added. ${moved.length} of ${this.keys.size} keys move (${Math.round(moved.length / this.keys.size * 100)}%).${stayed ? ` ${stayed} of them move between old shards, which gains nothing.` : ' All of them move to the new shard.'}`, stayed ? 'bad' : 'ok');
    return true;
  }

  arrive(m) {
    if (m.kind === 'insert') {
      for (const k of m.keys) this.keys.add(k);
      if (this.messages.length) return;
      const top = Math.max(...this.recent), who = this.recent.indexOf(top);
      const parts = this.recent.map((n, i) => `Shard ${i + 1}: ${n}`).join(', ');
      if (this.strategy === 'range' && top / BATCH >= 0.8) this.say(`Saved. ${parts}. Shard ${who + 1} is hot: it takes almost every write, and more shards would not help.`, 'bad');
      else this.say(`Saved. ${parts}.`, 'ok');
    } else if (m.kind === 'ask') {
      this.post({ kind: 'reply', shard: m.shard, ms: m.ms }, HOP * (m.ms === 100 ? 2.5 : 1));
    } else if (--this.job.left === 0) {
      const { shards, slowest, text } = this.job;
      this.say(shards === 1 ? `${text}: done in ${slowest} ms, one shard.` : `${text}: done in ${slowest} ms. All ${shards} replies were needed, so the slowest one set the time.`, slowest > 10 ? 'bad' : 'ok');
    }
  }

  advance(ms) {
    const target = this.now + ms;
    while (this.messages.length) {
      const m = this.messages.reduce((a, b) => (b.end < a.end ? b : a));
      if (m.end > target) { this.now = target; return; }
      this.messages = this.messages.filter(x => x !== m);
      this.now = m.end;
      this.arrive(m);
    }
  }

  tick(dt) {
    const before = this.said;
    this.advance(dt * SCALE);
    return this.said > before;
  }

  run() { while (this.busy) this.advance(HOP); }
}

const STRATEGIES = [['range', 'Range'], ['mod', 'Hash mod N'], ['buckets', '60 buckets']];
const EXAMPLE = [s => s.insert('rising'), s => s.query('one'), s => s.query('span'), s => s.insert('random'), s => s.query('other'), s => s.add()];

class DbShardingViz extends Viz {
  heading = 'Orders spread over shards';
  intro = 'Press New numbers, then Rising numbers, and watch where they go. Then add a shard.';
  settings = { strategy: 'range' };

  controls() {
    const strategy = this.choice('Strategy', STRATEGIES, this.settings.strategy, v => { this.settings.strategy = v; this.reset(); });
    strategy.lastChild.style.flexWrap = 'wrap';
    return [strategy];
  }

  nodes() {
    // A press while something is on its way finishes that first, so no press is lost.
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(() => { this.sim.run(); run(); }) }, text);
    const stack = (...b) => h('div', { class: 'viz-buttons', style: 'flex-direction: column' }, b);
    const card = (name, rows, buttons) => {
      const big = h('strong', {}), values = Array.from({ length: rows }, () => h('span', { class: 'viz-label' }));
      return { box: h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, name), big, values, buttons), big, values };
    };
    this.el = {
      client: card('Insert', 0, stack(button('New numbers', () => this.sim.insert('random')), button('Rising numbers', () => this.sim.insert('rising')))),
      router: card('Router', 1, stack(button('Find one', () => this.sim.query('one')), button('Find a span', () => this.sim.query('span')), button('By product', () => this.sim.query('other')), button('Add shard', () => this.sim.add()))),
      shards: Array.from({ length: MOST }, (_, i) => card(`Shard ${i + 1}`, 2)),
    };
    const column = (cards, style) => h('div', { class: 'viz-column', style }, cards.map(c => c.box));
    return [
      column([this.el.client]),
      column([this.el.router]),
      // On a phone the shards sit side by side and wrap.
      column(this.el.shards, 'grid-auto-flow: row; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); gap: .75rem'),
    ];
  }

  init() {
    this.sim = new Sharding(this.settings, (text, kind) => this.log(text, kind));
    this.example = 0;
  }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() { return EXAMPLE[this.example++ % EXAMPLE.length](this.sim) || this.sim.query('one'); }

  render() {
    const { sim, el } = this;
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const loads = sim.loads(), total = sim.keys.size;
    set(el.client.big, `${total} orders`);
    set(el.router.big, `${sim.count} shards`);
    set(el.router.values[0], 'Shard key: order number');
    el.shards.forEach((node, i) => {
      node.box.hidden = i >= sim.count;
      if (node.box.hidden) return;
      const hot = sim.strategy === 'range' && (sim.recent[i] ?? 0) / BATCH >= 0.8;
      set(node.big, `${loads[i]} orders`);
      set(node.values[0], sim.owns(i));
      set(node.values[1], sim.recent.length ? `Last insert: ${sim.recent[i] ?? 0}${hot ? ', hot' : ''}` : sim.asked.includes(i) ? 'Asked' : '');
      node.box.dataset.state = hot ? 'bad' : sim.messages.some(m => m.shard === i) ? 'here' : '';
    });
    const shown = el.shards.slice(0, sim.count), group = shown[0].box.parentElement;
    const client = el.client.box, router = el.router.box;
    const across = group.offsetLeft >= router.offsetLeft + router.offsetWidth;
    const wires = [{ a: client, b: router }, ...(across ? shown.map(n => ({ a: router, b: n.box })) : [{ a: router, b: group }])];
    const messages = sim.messages.map(m => {
      const to = across ? shown[m.shard].box : group, t = (sim.now - m.start) / (m.end - m.start);
      const back = m.kind === 'reply';
      return { a: back ? to : router, b: back ? router : to, t, text: m.kind === 'insert' ? `+${m.keys.length}` : back ? `${m.ms} ms` : `${m.shard + 1}?`, kind: back ? (m.ms > 10 ? 'bad' : 'answer') : 'ask' };
    });
    this.draw(wires, across ? messages : messages.slice(0, 1));
  }
}
define('db-sharding', DbShardingViz);
