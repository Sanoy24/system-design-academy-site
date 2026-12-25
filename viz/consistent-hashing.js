// A hash ring with up to six nodes. Shows which node owns each key, what moves when a node is added or removed,
// how virtual nodes even out the load, and what hash mod N would have moved instead. Everything is deterministic.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const KEYS = 10000;            // keys used to measure load and movement
export const NAMES = ['A', 'B', 'C', 'D', 'E', 'F'];
const SPAN = 2 ** 32, DOTS = 40;

/** FNV-1a and a final mix, so that names such as A#1 and A#2 land far apart. */
export function hash(text) {
  let n = 2166136261;
  for (const c of text) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
  n = Math.imul(n ^ (n >>> 16), 0x85ebca6b);
  n = Math.imul(n ^ (n >>> 13), 0xc2b2ae35);
  return (n ^ (n >>> 16)) >>> 0;
}

const HASHES = Array.from({ length: KEYS }, (_, i) => hash(`key:${i}`));
const percent = n => `${(n / KEYS * 100).toFixed(1)}%`;

/** The simulation, with no drawing. */
export class Ring {
  constructor({ vnodes = 1, nodes = 4 } = {}, say = () => {}) {
    this.speak = say;
    this.vnodes = vnodes;
    this.names = NAMES.slice(0, nodes);
    this.moved = new Set();   // indexes of keys that changed node in the last change
    this.last = null;         // { ring, mod }
    this.build();
  }

  build() {
    this.points = this.names.flatMap(node => Array.from({ length: this.vnodes }, (_, i) => ({ at: hash(`${node}#${i}`), node })))
      .sort((a, b) => a.at - b.at);
  }

  /** The node owning a position: the first point at or after it, going round. */
  owner(at) {
    let lo = 0, hi = this.points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.points[mid].at < at) lo = mid + 1; else hi = mid;
    }
    return this.points[lo % this.points.length].node;
  }

  owners() { return HASHES.map(at => this.owner(at)); }
  modOwners() { return HASHES.map(at => this.names[at % this.names.length]); }

  /** Keys held by each node. */
  loads() {
    const n = Object.fromEntries(this.names.map(x => [x, 0]));
    for (const node of this.owners()) n[node]++;
    return n;
  }

  change(edit, text) {
    const before = this.owners(), mod = this.modOwners();
    edit();
    this.build();
    const after = this.owners(), modAfter = this.modOwners();
    this.moved = new Set(after.flatMap((n, i) => (n === before[i] ? [] : [i])));
    this.last = { ring: this.moved.size, mod: modAfter.filter((n, i) => n !== mod[i]).length };
    this.speak(`${text} On the ring ${percent(this.last.ring)} of keys move. With hash mod N, ${percent(this.last.mod)} would move.`, 'ok');
    return true;
  }

  add() {
    const name = NAMES.find(n => !this.names.includes(n));
    if (!name) return false;
    return this.change(() => { this.names = [...this.names, name].sort(); }, `Node ${name} is added.`);
  }

  remove(name = this.names.at(-1)) {
    if (this.names.length <= 1 || !this.names.includes(name)) return false;
    return this.change(() => { this.names = this.names.filter(n => n !== name); }, `Node ${name} is removed.`);
  }

  setVnodes(v) {
    this.vnodes = v;
    this.build();
    this.moved = new Set();
    this.last = null;
    const n = Object.values(this.loads()), mean = KEYS / n.length;
    this.speak(`${v} ${v === 1 ? 'point' : 'points'} for each node. The fullest node holds ${(Math.max(...n) / mean).toFixed(2)} times its fair share, the emptiest ${(Math.min(...n) / mean).toFixed(2)}.`, Math.max(...n) / mean > 1.25 ? 'bad' : 'ok');
  }
}

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
// Identity colours, mixed from the theme tokens. Every node also has its letter.
const COLOURS = {
  A: 'var(--link)', B: 'var(--ok)', C: 'var(--here)', D: 'var(--bad)',
  E: 'color-mix(in srgb, var(--link) 45%, var(--bad))', F: 'var(--muted)',
};
const place = (at, r) => {
  const a = at / SPAN * 2 * Math.PI - Math.PI / 2;
  return [160 + r * Math.cos(a), 160 + r * Math.sin(a)];
};

class ConsistentHashingViz extends Viz {
  heading = 'Keys on a hash ring';
  intro = 'Press Add node and compare the two counts of moved keys. Then raise the points per node.';
  settings = { vnodes: 1 };

  controls() {
    return [this.choice('Points per node', [[1, '1'], [10, '10'], [100, '100']], this.settings.vnodes, v => { this.settings.vnodes = v; this.act(() => this.sim.setVnodes(v)); })];
  }

  nodes() {
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) }, text);
    this.ring = svg('svg', { viewBox: '0 0 320 320', role: 'img', 'aria-label': 'Hash ring' });
    // The base styles paths in the stage as wires, so colours here are set as inline styles.
    this.ring.style.cssText = 'width: 100%; max-width: 20rem; justify-self: center';
    this.rows = h('div', { style: 'display: grid; gap: .5rem' });
    this.moves = h('p', { class: 'viz-label' });
    const side = h('div', { class: 'viz-node', style: 'align-content: start; gap: .5rem; min-width: 0' },
      h('p', { class: 'viz-name' }, `Load: share of ${KEYS.toLocaleString('en')} keys`), this.rows, this.moves,
      h('div', { class: 'viz-buttons', style: 'flex-wrap: wrap' }, button('Add node', () => this.sim.add()), button('Remove node', () => this.sim.remove())));
    return [h('div', { style: 'grid-column: 1 / -1; display: grid; gap: 1rem; align-items: center; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr))' }, this.ring, side)];
  }

  init() {
    this.sim = new Ring(this.settings, (text, kind) => this.log(text, kind));
    this.progress = 1;
    this.drawn = '';
    this.example = 0;
  }

  /** A change of nodes is shown for a moment, with the moved keys ringed. */
  act(change) {
    super.act(() => { if (change() !== false) this.progress = 0; });
  }

  tick(dt) {
    this.progress = Math.min(1, this.progress + dt / 1.2);
    return this.progress === 1;
  }
  get busy() { return this.progress < 1; }
  next() {
    const step = [() => this.sim.add(), () => this.sim.remove('B'), () => this.sim.add()][this.example++ % 3];
    const done = step() || this.sim.remove() || false;
    if (done) this.progress = 0;
    return done;
  }

  render() {
    const { sim } = this;
    if (!this.rows) return;
    const key = `${sim.names}|${sim.vnodes}|${sim.moved.size}`;
    if (key === this.drawn) return;
    this.drawn = key;

    const parts = [];
    sim.points.forEach((p, i) => {
      // The arc that ends at this point belongs to its node.
      const from = sim.points.at(i - 1).at, size = (p.at - from + SPAN) % SPAN || SPAN;
      const [x1, y1] = place(from, 130), [x2, y2] = place(from + size, 130);
      const arc = size === SPAN ? svg('circle', { cx: 160, cy: 160, r: 130 }) : svg('path', { d: `M${x1} ${y1}A130 130 0 ${size > SPAN / 2 ? 1 : 0} 1 ${x2} ${y2}` });
      arc.style.cssText = `fill: none; stroke: ${COLOURS[p.node]}; stroke-width: 12`;
      parts.push(arc);
    });
    for (const p of sim.points) {
      if (sim.vnodes > 10) continue;
      const [x1, y1] = place(p.at, 122), [x2, y2] = place(p.at, 140), [tx, ty] = place(p.at, 151);
      const tick = svg('line', { x1, y1, x2, y2 });
      tick.style.cssText = 'stroke: var(--strong); stroke-width: 2';
      const label = svg('text', { x: tx, y: ty, 'text-anchor': 'middle', 'dominant-baseline': 'central' });
      label.style.cssText = `fill: var(--strong); font-size: ${sim.vnodes === 1 ? 14 : 10}px; font-weight: 600`;
      label.textContent = p.node;
      parts.push(tick, label);
    }
    for (let i = 0; i < DOTS; i++) {
      const at = HASHES[i], [x, y] = place(at, 106), moved = sim.moved.has(i);
      const dot = svg('circle', { cx: x, cy: y, r: moved ? 5.5 : 4 });
      dot.style.cssText = `fill: ${COLOURS[sim.owner(at)]}; stroke: ${moved ? 'var(--strong)' : 'none'}; stroke-width: 2`;
      parts.push(dot);
    }
    const hint = svg('text', { x: 160, y: 160, 'text-anchor': 'middle' });
    hint.style.cssText = 'fill: var(--muted); font-size: 13px';
    hint.textContent = 'clockwise to the owner';
    this.ring.replaceChildren(...parts, hint);
    this.ring.setAttribute('aria-label', `Hash ring with nodes ${sim.names.join(', ')}`);

    const loads = sim.loads(), top = Math.max(...Object.values(loads));
    this.rows.replaceChildren(...sim.names.map(n => h('div', { style: 'display: grid; grid-template-columns: 1rem minmax(0, 1fr) 3.5rem; gap: .5rem; align-items: center' },
      h('strong', { style: 'font-size: 1rem' }, n),
      h('span', { style: 'display: block; height: .75rem; background: var(--line); border-radius: 3px' },
        h('span', { style: `display: block; height: 100%; width: ${loads[n] / top * 100}%; background: ${COLOURS[n]}; border-radius: 3px` })),
      h('span', { style: 'text-align: right; font-variant-numeric: tabular-nums' }, percent(loads[n])))));
    this.moves.textContent = sim.last
      ? `Last change moved: ring ${percent(sim.last.ring)}, mod N ${percent(sim.last.mod)}. Ringed dots moved.`
      : `A fair share is ${percent(KEYS / sim.names.length)}. The dots are ${DOTS} sample keys.`;
  }
}
define('consistent-hashing', ConsistentHashingViz);
