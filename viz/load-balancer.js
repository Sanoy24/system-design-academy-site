// Clients, one load balancer and one to four servers. Shows HOW the balancer chooses a server, and the gap between
// what it believes about each server and what is true. Times are examples and everything is deterministic.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const EVERY = 100;               // ms between the requests of a batch
export const WORK = 550, SLOW = 3000;   // ms a healthy or a slow server needs for one request
export const QUICK = 20;                // ms to fail: a refused connection or an instant error
export const CHECK = 1000, FALL = 2, RISE = 2; // health checks: how often, failures to remove, passes to return
const HOP = 120, SCALE = 400;           // ms a message is drawn moving, and simulated ms per second on screen
export const CLIENTS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const MOST = 4;

/** FNV-1a: a small, well known hash. The same text always gives the same number. */
export const hash = text => [...text].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);

/** A tiny seeded generator, so that every run with the same seed makes the same choices. */
const seeded = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

/** The simulation, with no drawing. algorithm: 'rr', 'least', 'two' or 'hash'. deep: what the health check tests. */
export class LoadBalancer {
  constructor({ algorithm = 'rr', servers = 3, deep = false, seed = 1 } = {}, say = () => {}) {
    this.algorithm = algorithm;
    this.deep = deep;
    this.random = seeded(seed);
    this.speak = say;
    this.said = 0;
    this.now = 0;
    this.until = 0;      // the learner asked to wait until this time
    this.pending = [];   // times at which the next requests of a batch arrive
    this.requests = [];
    this.batch = null;
    this.cursor = 0;     // whose turn it is
    this.sent = 0;
    this.answered = 0;
    this.failed = 0;
    this.made = 0;
    this.servers = [];
    for (let i = 0; i < servers; i++) this.servers.push(this.create(true));
  }

  create(healthy) {
    const taken = this.servers.map(s => s.name);
    let n = 1;
    while (taken.includes(`Server ${n}`)) n++;
    return { name: `Server ${n}`, id: ++this.made, up: true, slow: false, broken: false, draining: false, healthy, fails: 0, passes: 0, inflight: 0, answered: 0, failed: 0 };
  }

  say(text, kind = '') { this.said++; this.speak(text, kind); }

  get busy() { return this.pending.length > 0 || this.requests.length > 0 || this.now < this.until; }

  /** The servers the balancer is willing to send new requests to. */
  eligible() { return this.servers.filter(s => s.healthy && !s.draining); }

  send(n = 1) {
    this.batch ??= { sent: 0, answered: 0, failed: 0, chosen: new Map(), peak: new Map() };
    const from = this.pending.length ? this.pending.at(-1) + EVERY : this.now;
    for (let i = 0; i < n; i++) this.pending.push(from + i * EVERY);
    return true;
  }

  /** Lets one health check period pass. */
  wait() { this.until = Math.max(this.until, this.now) + CHECK; return true; }

  /** The server the algorithm would choose, or null when there is none to choose. */
  pick(client) {
    const list = this.eligible();
    if (!list.length) return null;
    if (this.algorithm === 'hash') return list[hash(client) % list.length];
    if (this.algorithm === 'two') {
      if (list.length === 1) return list[0];
      const i = Math.floor(this.random() * list.length);
      let j = Math.floor(this.random() * (list.length - 1));
      if (j >= i) j++;
      return list[j].inflight < list[i].inflight ? list[j] : list[i];
    }
    // Both others look at the servers in turn order. Least connections takes the first with the smallest count.
    const n = this.servers.length;
    const turns = this.servers.map((_, k) => this.servers[(this.cursor + k) % n]).filter(s => list.includes(s));
    const chosen = this.algorithm === 'least' ? turns.reduce((a, b) => (b.inflight < a.inflight ? b : a)) : turns[0];
    this.cursor = (this.servers.indexOf(chosen) + 1) % n;
    return chosen;
  }

  arrive() {
    const number = ++this.sent, client = CLIENTS[(number - 1) % CLIENTS.length];
    const server = this.pick(client);
    this.batch.sent++;
    if (!server) {
      this.failed++; this.batch.failed++;
      this.say(`Request ${number} from client ${client}: no server is available, so the balancer itself answers 503.`, 'bad');
      return;
    }
    server.inflight++;
    const b = this.batch;
    b.chosen.set(server.name, (b.chosen.get(server.name) ?? 0) + 1);
    b.peak.set(server.name, Math.max(b.peak.get(server.name) ?? 0, server.inflight));
    const problem = !server.up ? 'refused the connection' : server.broken ? 'answered with an error' : '';
    const ms = problem ? QUICK : server.slow ? SLOW : WORK;
    this.requests.push({ number, client, server, start: this.now, end: this.now + ms, problem });
    this.say(`Request ${number} from client ${client} goes to ${server.name}.`);
  }

  finish(r) {
    this.requests = this.requests.filter(x => x !== r);
    const s = r.server;
    s.inflight--;
    if (r.problem) {
      s.failed++; this.failed++; if (this.batch) this.batch.failed++;
      this.say(`Request ${r.number} fails: ${s.name} ${r.problem}.`, 'bad');
    } else {
      s.answered++; this.answered++; if (this.batch) this.batch.answered++;
    }
    if (s.draining && !s.inflight && this.servers.includes(s)) this.say(`${s.name} has finished its last request. It is drained and can be stopped safely.`, 'ok');
  }

  check() {
    for (const s of this.servers) {
      if (s.up && !(this.deep && s.broken)) {
        s.fails = 0;
        if (s.healthy) continue;
        if (++s.passes < RISE) { this.say(`${s.name} passes a health check (${s.passes} of ${RISE}).`); continue; }
        s.healthy = true;
        this.say(`${s.name} passes ${RISE} checks in a row. The balancer sends to it again.`, 'ok');
      } else {
        s.passes = 0;
        if (!s.healthy) continue;
        if (++s.fails < FALL) { this.say(`${s.name} fails a health check (${s.fails} of ${FALL}). It is still in use.`, 'bad'); continue; }
        s.healthy = false;
        this.say(`${s.name} fails ${FALL} checks in a row. The balancer stops sending to it.`, 'bad');
      }
    }
  }

  summary() {
    const b = this.batch;
    this.batch = null;
    const per = map => this.servers.map(s => `${s.name}: ${map.get(s.name) ?? 0}`).join(', ');
    this.say(`Batch done: ${b.sent} sent, ${b.answered} answered, ${b.failed} failed. Sent to ${per(b.chosen)}.${b.sent > 1 ? ` Most in flight at once: ${per(b.peak)}.` : ''}`, b.failed ? 'bad' : 'ok');
  }

  /** Moves the clock forward. It stops when nothing is left to do, so results do not depend on the frame rate. */
  advance(ms) {
    const target = this.now + ms;
    while (this.busy) {
      const due = (Math.floor(this.now / CHECK) + 1) * CHECK;
      const end = Math.min(Infinity, ...this.requests.map(r => r.end));
      const next = Math.min(due, end, this.pending[0] ?? Infinity, this.until > this.now ? this.until : Infinity);
      // A request sent "now" arrives at the current time.
      const t = Math.max(this.now, next);
      if (t > target) { this.now = target; return; }
      this.now = t;
      for (const r of this.requests.filter(r => r.end <= t)) this.finish(r);
      if (t === due) this.check();
      while (this.pending.length && this.pending[0] <= t) { this.pending.shift(); this.arrive(); }
      if (this.batch && !this.pending.length && !this.requests.length) this.summary();
    }
  }

  tick(dt) {
    const before = this.said;
    this.advance(dt * SCALE);
    return this.said > before;
  }

  /** Runs until nothing is left to do. For tests. */
  run() { while (this.busy) this.advance(EVERY); }

  setDeep(deep) {
    this.deep = deep;
    this.say(deep ? 'The health check now asks each server to do a little real work.' : 'The health check now only asks whether the server answers at all.');
  }

  /** what: 'slow', 'broken', 'stopped' or 'draining'. */
  toggle(i, what) {
    const s = this.servers[i];
    if (what === 'stopped') {
      s.up = !s.up;
      if (!s.up) {
        for (const r of this.requests) if (r.server === s) { r.problem = 'stopped while working on it'; r.end = this.now + QUICK; }
        this.say(`${s.name} stops without warning.${s.healthy ? ' The balancer does not know yet.' : ''}`, 'bad');
      } else this.say(`${s.name} starts again.${s.healthy ? '' : ` The balancer waits for ${RISE} passing checks.`}`);
      return;
    }
    s[what] = !s[what];
    if (what === 'slow') this.say(s.slow ? `${s.name} becomes slow: ${SLOW / 1000} s a request, not ${WORK} ms. It still passes health checks.` : `${s.name} is fast again.`, s.slow ? 'bad' : '');
    else if (what === 'broken') this.say(s.broken ? `${s.name} now fails every request at once, but still answers a simple health check.` : `${s.name} is repaired.`, s.broken ? 'bad' : '');
    else if (!s.draining) this.say(`${s.name} takes new requests again.`);
    else this.say(`${s.name} is draining: no new requests${s.inflight ? `, and ${s.inflight} in flight ${s.inflight === 1 ? 'is' : 'are'} allowed to finish` : '. Nothing is in flight, so it can be stopped safely'}.`);
  }

  add() {
    if (this.servers.length >= MOST) return;
    const s = this.create(false);
    this.servers.push(s);
    this.say(`${s.name} is added. It gets no requests until it has passed ${RISE} health checks.`);
  }

  remove() {
    if (this.servers.length <= 1) return;
    const s = this.servers.pop();
    this.cursor %= this.servers.length;
    for (const r of this.requests) if (r.server === s) { r.problem = 'was removed while working on it'; r.end = this.now + QUICK; }
    this.say(`${s.name} is removed at once.${s.inflight ? ` ${s.inflight} in flight ${s.inflight === 1 ? 'is' : 'are'} cut off. Draining first would have avoided that.` : ''}`, s.inflight ? 'bad' : '');
  }

  /** The clients that hashing sends to this server at the moment. */
  clientsOf(server) {
    const list = this.eligible(), i = list.indexOf(server);
    return i < 0 ? [] : CLIENTS.filter(c => hash(c) % list.length === i);
  }
}

const ALGORITHMS = [['rr', 'Round robin'], ['least', 'Least connections'], ['two', 'Two random'], ['hash', 'Client hash']];

class LoadBalancerViz extends Viz {
  heading = 'How a load balancer chooses';
  intro = 'Press Send 24. Then make a server slow, or stop one, and send again. Step follows one event at a time.';
  settings = { algorithm: 'rr', deep: false };

  controls() {
    const algorithm = this.choice('Choose by', ALGORITHMS, this.settings.algorithm, v => { this.settings.algorithm = v; this.act(() => { this.sim.algorithm = v; }); });
    algorithm.lastChild.style.flexWrap = 'wrap'; // four options do not fit one row on a phone
    return [
      algorithm,
      this.choice('Health check', [[false, 'Shallow'], [true, 'Deep']], this.settings.deep, v => { this.settings.deep = v; this.act(() => this.sim.setDeep(v)); }),
    ];
  }

  nodes() {
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) }, text);
    const card = (name, rows, ...buttonRows) => {
      const values = rows.map(() => h('span', { class: 'viz-label' }));
      const big = h('strong', {});
      return { box: h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, name), big, values, buttonRows), name: null, big, values };
    };
    const stack = (...b) => h('div', { class: 'viz-buttons', style: 'flex-direction: column' }, b);
    this.el = {
      clients: card('Clients', [1, 2], stack(button('Send 1', () => this.sim.send(1)), button('Send 24', () => this.sim.send(24)), button('Wait 1 s', () => this.sim.wait()))),
      balancer: card('Load balancer', [1], stack(button('Add server', () => this.sim.add()), button('Remove one', () => this.sim.remove()))),
      servers: Array.from({ length: MOST }, (_, i) => {
        const toggles = [['slow', 'Slow', 'Fast'], ['broken', 'Break', 'Repair'], ['stopped', 'Stop', 'Start'], ['draining', 'Drain', 'Undrain']]
          .map(([what, off, on]) => ({ what, off, on, el: button(off, () => this.sim.toggle(i, what)) }));
        // Two equal columns, so that a longer label never pushes a button out of the card.
        const row = list => h('div', { class: 'viz-buttons', style: 'display: grid; grid-template-columns: 1fr 1fr' }, list.map(t => { t.el.style.cssText = 'min-width: 0; padding-inline: .2rem'; return t.el; }));
        const c = card(`Server ${i + 1}`, [1, 2], row(toggles.slice(0, 2)), row(toggles.slice(2)));
        c.toggles = toggles;
        c.title = c.box.firstChild;
        return c;
      }),
    };
    const column = (cards, style) => h('div', { class: 'viz-column', style }, cards.map(c => c.box));
    return [
      column([this.el.clients]),
      column([this.el.balancer]),
      // On a phone the servers sit two by two.
      column(this.el.servers, 'grid-auto-flow: row; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); gap: .75rem'),
    ];
  }

  init() { this.sim = new LoadBalancer(this.settings, (text, kind) => this.log(text, kind)); }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() { return this.sim.send(1); }

  render() {
    const { sim, el } = this;
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    set(el.clients.big, `${sim.sent} sent`);
    set(el.clients.values[0], `${sim.answered} answered`);
    set(el.clients.values[1], `${sim.failed} failed`);
    el.clients.box.dataset.state = sim.failed ? 'bad' : '';
    set(el.balancer.big, `${sim.eligible().length} of ${sim.servers.length} usable`);
    set(el.balancer.values[0], sim.pending.length ? `${sim.pending.length} still to come` : 'Health check every 1 s');

    el.servers.forEach((node, i) => {
      const s = sim.servers[i];
      node.box.hidden = !s;
      if (!s) return;
      set(node.title, s.name);
      set(node.big, `${s.inflight} in flight`);
      const belief = s.draining ? 'draining' : s.healthy ? 'healthy' : 'out';
      const truth = !s.up ? 'stopped' : s.broken ? 'errors' : s.slow ? 'slow' : 'fine';
      set(node.values[0], `Balancer: ${belief}. Truth: ${truth}.`);
      set(node.values[1], sim.algorithm === 'hash' ? `Clients: ${sim.clientsOf(s).join(' ') || 'none'}` : `${s.answered} answered, ${s.failed} failed`);
      node.box.dataset.state = !s.up || s.broken || s.slow ? 'bad' : !s.healthy || s.draining ? 'off' : s.inflight ? 'here' : '';
      for (const t of node.toggles) {
        const on = t.what === 'stopped' ? !s.up : s[t.what];
        set(t.el, on ? t.on : t.off);
        t.el.setAttribute('aria-label', `${t.el.textContent} ${s.name}`);
      }
    });

    const shown = el.servers.slice(0, sim.servers.length), group = shown[0].box.parentElement;
    const clients = el.clients.box, mid = el.balancer.box;
    const across = group.offsetLeft >= mid.offsetLeft + mid.offsetWidth;
    // Stacked, as on a phone, the servers share one wire so that no line runs behind a card.
    const wires = [{ a: clients, b: mid }, ...(across ? shown.map((n, i) => ({ a: mid, b: n.box, off: !sim.servers[i].healthy || sim.servers[i].draining })) : [{ a: mid, b: group }])];
    const messages = sim.requests.flatMap(r => {
      const i = sim.servers.indexOf(r.server);
      if (i < 0) return [];
      const to = across ? shown[i].box : group, age = sim.now - r.start, left = r.end - sim.now;
      const text = `${sim.algorithm === 'hash' ? r.client : r.number}`;
      if (left < Math.min(HOP, (r.end - r.start) / 2)) return [{ a: to, b: mid, t: 1 - left / HOP, text: r.problem ? 'fail' : 'ok', kind: r.problem ? 'bad' : 'answer' }];
      return age < HOP ? [{ a: mid, b: to, t: age / HOP, text, kind: 'ask' }] : [];
    });
    this.draw(wires, messages);
  }
}
define('load-balancer', LoadBalancerViz);
