// Base for the map of a finished design in a Part 11 chapter: requests travel through the parts, and parts can be stopped.
// A design supplies a World (no drawing, tested in tools/test.mjs) and a subclass of Tour that lays out its parts.
import { h } from '../app/dom.js';
import { Viz } from './base.js';

const HOP = 1.1; // seconds for one hop

/**
 * A story is a generator method of a World. Each yield is one event, and the code after it runs when the event is over:
 *   { from, to, text, say, kind }  a message with the label `text` travels
 *   { at, say, kind }              something happens inside one part
 */
export class World {
  parts = {};            // id -> name, for the parts that can be stopped
  down = new Set();
  up(id) { return !this.down.has(id); }
  /** Stops or starts a part. Returns [text, kind]. */
  toggle(id) {
    if (this.down.delete(id)) return [`${this.parts[id]}: running again.`, 'ok'];
    this.down.add(id);
    return [`${this.parts[id]}: stopped.`, 'bad'];
  }
}

/** Runs a story to its end and returns its events. For tests. */
export const tell = story => [...story];

export class Tour extends Viz {
  // ---- supplied by each design ----
  /** The World class. */
  World = World;
  /** [[id, name, what it is, label of its stop button or null], ...] in the order of the grid, three to a row. */
  cards = [];
  /** [[from, to], ...] */
  wires = [];
  /** [[method of the World, label], ...] */
  actions = [];
  /** Methods of the World in the order that Play and Step run them. */
  script = [];
  /** id -> what the part holds now, in a few words. */
  holds() { return {}; }

  init() {
    this.world = new this.World();
    this.story = this.event = null;
    this.t = 0;
    this.scene = 0;
    this.setup();
  }
  /** Applies the learner's settings to a new world. */
  setup() {}

  controls() {
    this.buttons = this.actions.map(([name, label]) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.run(name) }, label));
    return [h('div', { class: 'tour-actions', role: 'group', 'aria-label': 'Send something' }, this.buttons)];
  }

  nodes() {
    this.classList.add('tour');
    this.el = {};
    return this.cards.map(([id, name, what, stop]) => {
      const held = h('strong'), btn = stop && h('button', { type: 'button', class: 'viz-btn', onclick: () => this.flip(id) }, stop);
      const node = h('div', { class: 'viz-node' }, h('span', { class: 'viz-name' }, name), h('span', { class: 'viz-label' }, what), held, btn);
      this.el[id] = { node, held, btn, stop };
      return node;
    });
  }

  run(name) {
    if (this.story) return;
    this.act(() => this.begin(name));
  }

  flip(id) {
    if (this.story) return;
    this.log(...this.world.toggle(id));
    this.render();
  }

  begin(name) {
    this.story = this.world[name]();
    this.advance();
  }

  advance() {
    const { value, done } = this.story.next();
    this.t = 0;
    this.event = done ? null : value;
    if (done) this.story = null;
  }

  get busy() { return !!this.story; }

  next() {
    this.begin(this.script[this.scene++ % this.script.length]);
    return true;
  }

  /** The first press already moves something, instead of only placing the message. */
  step() {
    const idle = !this.busy;
    super.step();
    if (idle && this.busy) super.step();
  }

  tick(dt) {
    this.t += dt / HOP;
    if (this.t < 1) return false;
    this.log(this.event.say, this.event.kind);
    this.advance();
    return true;
  }

  render() {
    const w = this.world, e = this.event, holds = this.holds(w);
    for (const [id, { node, held, btn, stop }] of Object.entries(this.el)) {
      const off = !w.up(id);
      node.dataset.state = off ? 'bad' : e && (e.to ?? e.at) === id ? 'here' : '';
      held.textContent = off ? 'Stopped' : holds[id] ?? '';
      if (!btn) continue;
      btn.textContent = off ? 'Start' : stop;
      btn.setAttribute('aria-disabled', !!this.story);
    }
    this.buttons.forEach(b => b.setAttribute('aria-disabled', !!this.story));
    this.draw(this.wires.map(([a, b]) => ({ a: this.el[a].node, b: this.el[b].node, off: !w.up(a) || !w.up(b) })),
      e?.from ? [{ a: this.el[e.from].node, b: this.el[e.to].node, t: Math.min(1, this.t), text: e.text, kind: e.kind === 'ok' ? 'answer' : e.kind }] : []);
  }
}
