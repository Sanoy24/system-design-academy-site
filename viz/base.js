// Shared base for every visualizer: play, pause, step, reset, speed, the log, and drawing of wires and messages.
// The contract is described in docs/architecture.md.
import { h } from '../app/dom.js';

const STEP = 1 / 60, GAP = 0.8, BEAT = 1.4;
const NS = 'http://www.w3.org/2000/svg';

// Node has no HTMLElement. The fallback lets tests import a visualizer file for its simulation class.
export class Viz extends (globalThis.HTMLElement ?? class {}) {
  // ---- supplied by each visualizer ----
  heading = 'Simulation';
  intro = 'Press Step to follow one event at a time.';
  /** Puts the simulation in its first state. Runs at the start and on every reset. */
  init() {}
  /** Moves the simulation by dt seconds. Returns true when something worth reading happened. */
  tick() { return false; }
  /** Draws the current state. */
  render() {}
  /** True while something is still on its way. */
  get busy() { return false; }
  /** Starts the next example action when nothing is happening. Returns false when there is none. */
  next() { return false; }
  /** Elements above the drawing: the inputs the learner can change. */
  controls() { return []; }
  /** Elements inside the drawing. */
  nodes() { return []; }

  // ---- lifecycle ----
  connectedCallback() {
    if (!this.stage) this.build();
    this.still = matchMedia('(prefers-reduced-motion: reduce)');
    this.seen = new IntersectionObserver(es => { this.visible = es.at(-1).isIntersecting; });
    this.seen.observe(this);
    this.sized = new ResizeObserver(() => this.render());
    this.sized.observe(this.stage);
  }

  disconnectedCallback() {
    this.setMode(null);
    this.seen.disconnect();
    this.sized.disconnect();
  }

  build() {
    this.speed = 1;
    this.visible = true;
    this.classList.add('viz');
    this.setAttribute('role', 'group');
    this.setAttribute('aria-label', `Simulation: ${this.heading}`);
    this.lines = document.createElementNS(NS, 'svg');
    this.lines.setAttribute('aria-hidden', 'true');
    this.pills = h('div', { class: 'viz-pills', 'aria-hidden': 'true' });
    this.stage = h('div', { class: 'viz-stage' }, this.lines, this.nodes(), this.pills);
    this.now = h('p', { class: 'viz-now', role: 'status' });
    this.list = h('ol', { class: 'viz-log', tabindex: '0', 'aria-label': 'Log' });
    this.playBtn = h('button', { type: 'button', class: 'btn viz-play', onclick: () => this.setMode(this.running ? null : 'play') });
    const speed = h('select', { onchange: () => { this.speed = Number(speed.value); } },
      [0.5, 1, 2].map(x => h('option', { value: x, selected: x === 1 }, `${x}×`)));
    this.append(h('p', { class: 'viz-title' }, this.heading), h('div', { class: 'viz-controls' }, this.controls()), this.stage,
      h('div', { class: 'viz-bar' }, this.playBtn,
        h('button', { type: 'button', class: 'btn', onclick: () => this.step() }, 'Step'),
        h('button', { type: 'button', class: 'btn quiet', onclick: () => this.reset() }, 'Reset'),
        h('label', { class: 'viz-speed' }, 'Speed', speed)),
      this.now,
      h('details', {}, h('summary', {}, 'Log'), this.list));
    this.reset();
  }

  // ---- running ----
  // mode: null (paused), 'play' (keeps starting examples), 'finish' (until quiet), 'step' (until the next event).
  get running() { return this.mode === 'play' || this.mode === 'finish'; }

  setMode(mode) {
    this.mode = mode;
    this.wait = mode === 'play' ? GAP : 0;
    this.beat = 0;
    this.playBtn.textContent = this.running ? 'Pause' : 'Play';
    this.now.setAttribute('aria-live', mode === 'play' ? 'off' : 'polite'); // nonstop play would flood a screen reader
    if (!mode) { cancelAnimationFrame(this.frame); this.frame = 0; }
    else if (!this.frame) { this.last = performance.now(); this.frame = requestAnimationFrame(t => this.loop(t)); }
  }

  loop(t) {
    const dt = Math.min(0.05, Math.max(0, (t - this.last) / 1000)) * this.speed;
    this.last = t;
    this.frame = requestAnimationFrame(x => this.loop(x));
    if (!this.visible) return;
    if (this.busy) {
      let hit;
      if (!this.still.matches) hit = this.tick(dt);
      else if ((this.beat += dt) >= BEAT) { this.beat = 0; hit = this.jump(); } // reduced motion: one event per beat, no movement
      if (hit && this.mode === 'step') this.setMode(null);
    } else if (this.mode !== 'play') this.setMode(null);
    else if ((this.wait += dt) >= GAP) { this.wait = 0; if (!this.next()) this.setMode(null); }
    this.render();
  }

  /** Runs to the next event at once. */
  jump() {
    while (this.busy) if (this.tick(STEP)) return true;
    return false;
  }

  step() {
    if (this.mode === 'step') { // a second press does not wait for the movement
      this.jump();
      if (!this.busy) { this.setMode(null); this.render(); return; } // the story ended: show that before starting another
    }
    if (!this.busy) { this.setMode(null); this.next(); }
    else if (this.still.matches) { this.setMode(null); this.jump(); }
    else this.setMode('step');
    this.render();
  }

  /** Wraps something the learner did. It plays out by itself, unless they paused halfway through something else. */
  act(change) {
    const was = this.busy;
    change();
    if (!this.mode && !was && this.busy) this.setMode('finish');
    this.render();
  }

  reset() {
    this.setMode(null);
    this.list.replaceChildren();
    this.now.textContent = this.intro;
    this.now.dataset.kind = '';
    this.init();
    this.render();
  }

  /** Adds a sentence to the log. kind: '', 'ok' or 'bad'. */
  log(text, kind = '') {
    this.now.textContent = text;
    this.now.dataset.kind = kind;
    this.list.append(h('li', { 'data-kind': kind }, text));
    if (this.list.childElementCount > 200) this.list.firstElementChild.remove();
    this.list.scrollTop = this.list.scrollHeight;
  }

  // ---- drawing ----
  /** A group of radio buttons. options: [[value, label], ...] */
  choice(label, options, value, onpick) {
    const name = `viz-${label}-${Math.random()}`;
    return h('fieldset', { class: 'viz-choice' }, h('legend', {}, label),
      h('div', {}, options.map(([v, text]) => h('label', {}, h('input', { type: 'radio', name, checked: v === value, onchange: () => onpick(v) }), h('span', {}, text)))));
  }

  /** wires: { a, b, off }. messages: { a, b, t, text, kind }, where t runs from 0 at a to 1 at b. a and b are elements in the stage. */
  draw(wires, messages) {
    while (this.lines.childElementCount < wires.length) this.lines.append(document.createElementNS(NS, 'path'));
    [...this.lines.children].forEach((p, i) => {
      const w = wires[i];
      p.setAttribute('d', w ? curve(w.a, w.b).d : '');
      p.toggleAttribute('data-off', !!w?.off);
    });
    while (this.pills.childElementCount < messages.length) this.pills.append(h('span'));
    [...this.pills.children].forEach((el, i) => {
      const m = messages[i];
      el.hidden = !m;
      if (!m) return;
      const p = curve(m.a, m.b).at(this.still?.matches ? 0.5 : m.t);
      el.textContent = m.text;
      el.dataset.kind = m.kind;
      el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`;
    });
  }
}

const box = el => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });

/** A curve between the facing sides of two elements, across or down depending on how they are laid out. */
function curve(from, to) {
  const a = box(from), b = box(to);
  const across = b.x >= a.x + a.w || a.x >= b.x + b.w;
  const down = b.y >= a.y + a.h || a.y >= b.y + b.h;
  const side = (p, q) => (across && !(down && Math.abs(q.y - p.y) > Math.abs(q.x - p.x))
    ? { x: q.x > p.x ? p.x + p.w : p.x, y: p.y + p.h / 2 }
    : { x: p.x + p.w / 2, y: q.y > p.y ? p.y + p.h : p.y });
  const s = side(a, b), e = side(b, a);
  const flat = s.y === a.y + a.h / 2;
  const mx = (s.x + e.x) / 2, my = (s.y + e.y) / 2;
  const c1 = flat ? { x: mx, y: s.y } : { x: s.x, y: my }, c2 = flat ? { x: mx, y: e.y } : { x: e.x, y: my };
  const mix = (t, k) => (1 - t) ** 3 * s[k] + 3 * (1 - t) ** 2 * t * c1[k] + 3 * (1 - t) * t * t * c2[k] + t ** 3 * e[k];
  return { d: `M${s.x} ${s.y}C${c1.x} ${c1.y} ${c2.x} ${c2.y} ${e.x} ${e.y}`, at: t => ({ x: mix(t, 'x'), y: mix(t, 'y') }) };
}

export const define = (id, type) => globalThis.customElements?.define(`viz-${id}`, type);
