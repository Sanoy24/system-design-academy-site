// Users, a load balancer, one to four servers of a chosen size, and one database. Shows what scaling up and scaling out
// buy, that neither helps once the shared database is full, and what happens when a server fails.
// The model works one second at a time, with requests arriving perfectly evenly.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const CORES = 4, PER_SERVER = 100, DATABASE = 300; // cores in a 1× server, and requests finished per second
export const WORK_MS = 40, QUERY_MS = 10;                 // time one request needs when nothing is waiting
const SLOW_MS = 250, SECOND = 1.8;                        // SECOND: how long one simulated second takes on screen
const requests = n => `${n} ${n === 1 ? 'request' : 'requests'}`;

/** The simulation, with no drawing. servers: how many, size: 1, 2 or 4, load: requests per second. */
export class HorizontalScaling {
  constructor({ servers = 1, size = 1, load = 80 } = {}, say = () => {}) {
    this.size = size;
    this.load = load;
    this.say = say;
    this.servers = Array.from({ length: servers }, (_, i) => ({ name: `Server ${i + 1}`, up: true, listed: true, queue: 0, done: 0 }));
    this.queue = 0;    // waiting at the database
    this.seconds = 0;
    this.p = null;     // progress of the second under way, or null
    this.last = null;  // what happened in the latest second
    this.lost = 0;     // waiting requests that went down with a server, not yet reported
    this.total = { arrived: 0, answered: 0, refused: 0, failed: 0 };
  }

  get capacity() { return PER_SERVER * this.size; }
  get busy() { return this.p !== null; }
  get waiting() { return this.queue + this.servers.reduce((n, s) => n + s.queue, 0); }

  /** How many requests the load balancer gives each server this second. */
  shares() {
    const listed = this.servers.filter(s => s.listed);
    return this.servers.map(s => {
      const i = listed.indexOf(s);
      return i < 0 ? 0 : Math.floor(this.load / listed.length) + (i < this.load % listed.length ? 1 : 0);
    });
  }

  toggle(i) {
    const s = this.servers[i];
    s.up = !s.up;
    if (s.up) { this.say(`${s.name} starts again. The load balancer sends to it once a health check has passed, at the end of the next second.`); return; }
    const lost = s.queue;
    this.lost += lost;
    s.queue = 0;
    s.done = 0;
    this.say(`${s.name} stops.${lost ? ` The ${requests(lost)} waiting there ${lost === 1 ? 'is' : 'are'} lost.` : ''}${s.listed ? ' The load balancer does not know yet.' : ''}`, 'bad');
  }

  start() {
    if (this.busy) return false;
    this.p = 0;
    return true;
  }

  tick(dt) {
    if (!this.busy) return false;
    this.p += dt / SECOND;
    if (this.p < 1) return false;
    this.p = null;
    this.run();
    return true;
  }

  run() {
    const shares = this.shares(), cap = this.capacity;
    let passed = 0, refused = 0, failed = this.lost, gone = [];
    const listed = this.servers.some(s => s.listed);
    if (!listed) failed += this.load;
    this.servers.forEach((s, i) => {
      s.done = 0;
      if (!s.up) { failed += shares[i]; if (shares[i]) gone.push(s.name); return; }
      const all = s.queue + shares[i];
      s.done = Math.min(cap, all);
      const left = all - s.done;
      s.queue = Math.min(cap, left); // a line holds at most one second of work
      refused += left - s.queue;
      passed += s.done;
    });

    const all = this.queue + passed, answered = Math.min(DATABASE, all), left = all - answered;
    this.queue = Math.min(DATABASE, left);
    const refusedByDatabase = left - this.queue;
    refused += refusedByDatabase;

    // The health check: by the next second the load balancer knows which servers are on.
    const dropped = this.servers.filter(s => s.listed && !s.up).map(s => s.name);
    const added = this.servers.filter(s => !s.listed && s.up).map(s => s.name);
    for (const s of this.servers) s.listed = s.up;

    const ready = this.servers.filter(s => s.up);
    const lineAtServers = ready.reduce((n, s) => n + s.queue, 0);
    const wait = (ready.length ? lineAtServers / (ready.length * cap) : 0) + this.queue / DATABASE;
    const ms = ready.length ? Math.round(WORK_MS + QUERY_MS + wait * 1000) : null;

    this.seconds++;
    this.lost = 0;
    const t = this.total;
    t.arrived += this.load; t.answered += answered; t.refused += refused; t.failed += failed;
    this.last = { load: this.load, answered, refused, failed, ms, passed };

    const text = [`Second ${this.seconds}: ${requests(this.load)} arrive and ${answered} ${answered === 1 ? 'is' : 'are'} answered.`];
    if (failed) text.push(`${failed} fail${failed === 1 ? 's' : ''}${gone.length ? `, sent to ${gone.join(' and ')}, which ${gone.length > 1 ? 'are' : 'is'} off` : ''}.`);
    if (refused) text.push(`${refused} ${refused === 1 ? 'is' : 'are'} turned away because a line is full.`);
    if (this.queue || refusedByDatabase) text.push(`The database is the limit: it finishes ${DATABASE} a second, and ${this.queue} are waiting for it.`);
    if (lineAtServers) text.push(`The servers are ${this.queue ? 'also ' : 'the '}${this.queue ? 'full' : 'limit'}: ${lineAtServers} are waiting in their lines.`);
    if (ms !== null) text.push(`A request arriving now would take about ${ms.toLocaleString('en')} ms.`);
    if (dropped.length) text.push(`The health check fails for ${dropped.join(' and ')}, so the load balancer stops sending there.`);
    if (added.length) text.push(`The health check passes for ${added.join(' and ')}, so the load balancer sends there again.`);
    this.say(text.join(' '), failed || refused ? 'bad' : ms !== null && ms <= SLOW_MS ? 'ok' : '');
  }
}

class HorizontalScalingViz extends Viz {
  heading = 'Scale up or scale out';
  intro = 'Choose the servers and the load, then press Step to run one second.';
  settings = { servers: 1, size: 1, load: 80 };

  controls() {
    const setup = (key, label, options) => this.choice(label, options, this.settings[key], v => { this.settings[key] = v; this.reset(); });
    return [
      setup('servers', 'Servers', [[1, '1'], [2, '2'], [4, '4']]),
      setup('size', 'Size of each', [[1, '1×'], [2, '2×'], [4, '4×']]),
      this.choice('Requests per second', [[80, '80'], [150, '150'], [250, '250'], [350, '350']], this.settings.load,
        v => { this.settings.load = v; this.act(() => { this.sim.load = v; }); }),
    ];
  }

  nodes() {
    const card = (name, rows, button) => {
      const labels = [], values = [];
      const body = rows.flatMap(text => {
        const label = text && h('span', { class: 'viz-label' }, text), value = h('strong', {});
        labels.push(label); values.push(value);
        return label ? [label, value] : [value];
      });
      const note = h('span', { class: 'viz-label' });
      return { box: h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, name), body, note, button && h('div', { class: 'viz-buttons' }, button)), labels, values, note };
    };
    const server = i => {
      const button = h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(() => this.sim.toggle(i)) }, 'Turn off');
      return { ...card(`Server ${i + 1}`, [''], button), button };
    };
    this.el = {
      users: card('Users', ['Send each second', 'Answered', 'Refused or failed', 'Time for one request']),
      balancer: card('Load balancer', ['Sends to']),
      servers: [0, 1, 2, 3].map(server),
      db: card('Database', ['Answered']),
    };
    this.el.balancer.box.style.alignContent = 'start'; // beside the taller users card on a phone
    const column = (cards, style) => h('div', { class: 'viz-column', style }, cards.map(c => c.box));
    return [
      column([this.el.users, this.el.balancer]),
      // On a phone the four servers sit two by two, not in one squeezed row.
      column(this.el.servers, 'grid-auto-flow: row; grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr)); gap: .75rem'),
      column([this.el.db]),
    ];
  }

  init() { this.sim = new HorizontalScaling(this.settings, (text, kind) => this.log(text, kind)); }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() { return this.sim.start(); }

  // One press of Step is one whole second: start it, then move it to its end.
  step() {
    const idle = !this.busy;
    super.step();
    if (idle && this.busy) super.step();
  }

  render() {
    const { sim, el } = this, last = sim.last;
    const set = (node, i, text) => { if (node.values[i].textContent !== text) node.values[i].textContent = text; };

    set(el.users, 0, String(sim.load));
    set(el.users, 1, last ? String(last.answered) : '–');
    set(el.users, 2, last ? String(last.refused + last.failed) : '–');
    set(el.users, 3, !last ? '–' : last.ms === null ? 'No answer' : `${last.ms.toLocaleString('en')} ms`);
    el.users.box.dataset.state = last && (last.refused || last.failed || last.ms > SLOW_MS) ? 'bad' : '';
    el.users.note.hidden = true;

    const listed = sim.servers.filter(s => s.listed).length;
    set(el.balancer, 0, `${listed} ${listed === 1 ? 'server' : 'servers'}`);
    el.balancer.note.hidden = true;

    el.servers.forEach((node, i) => {
      const s = sim.servers[i];
      node.box.hidden = !s;
      if (!s) return;
      set(node, 0, !s.up ? 'Off' : last ? `${Math.round(s.done / sim.capacity * 100)}% busy` : 'Ready');
      node.note.textContent = s.up ? `${CORES * sim.size} cores, ${s.queue} waiting` : s.listed ? 'Not yet noticed' : 'Not used';
      node.box.dataset.state = !s.up || s.queue ? 'bad' : '';
      node.button.textContent = s.up ? 'Turn off' : 'Turn on';
      node.button.setAttribute('aria-label', `${node.button.textContent} ${s.name}`);
    });

    el.db.labels[0].textContent = `Limit ${DATABASE} a second`;
    set(el.db, 0, last ? `${last.answered}` : '–');
    el.db.note.textContent = `${sim.queue} waiting`;
    el.db.box.dataset.state = sim.queue ? 'bad' : '';

    const shares = sim.shares(), from = el.users.box, mid = el.balancer.box, db = el.db.box;
    const shown = el.servers.slice(0, sim.servers.length), group = shown[0].box.parentElement;
    const done = sim.servers.map((s, i) => (s.up ? Math.min(sim.capacity, s.queue + shares[i]) : 0));
    const lost = i => !sim.servers[i].up && shares[i] > 0;
    const leg = Math.min(2, Math.floor(sim.p * 3)), t = sim.p * 3 - leg;
    const first = { a: from, b: mid, t, text: String(sim.load), kind: 'ask' };
    let wires, messages = [];
    if (group.offsetLeft >= mid.offsetLeft + mid.offsetWidth) {
      // Side by side: the balancer and the database stand in as very tall boxes with the same centre, so that every
      // wire leaves and arrives sideways instead of running behind the other cards.
      const tall = box => ({ offsetLeft: box.offsetLeft, offsetWidth: box.offsetWidth, offsetTop: box.offsetTop + box.offsetHeight / 2 - 2000, offsetHeight: 4000 });
      const fan = tall(mid), sink = tall(db);
      wires = [{ a: from, b: mid }, ...sim.servers.flatMap((s, i) => [{ a: fan, b: shown[i].box, off: !s.up }, { a: shown[i].box, b: sink, off: !s.up }])];
      if (sim.busy) messages = leg === 0 ? [first] : shown.map((node, i) => {
        const n = leg === 1 ? shares[i] : done[i];
        return n && { a: leg === 1 ? fan : node.box, b: leg === 1 ? node.box : sink, t, text: String(n), kind: leg === 1 && lost(i) ? 'bad' : 'ask' };
      }).filter(Boolean);
    } else {
      // Stacked, as on a phone: the servers share one wire in and one out, so no label lands on top of a card.
      wires = [{ a: from, b: mid }, { a: mid, b: group }, { a: group, b: db }];
      const parts = shares.filter(Boolean), passed = done.reduce((a, b) => a + b, 0);
      if (sim.busy && leg === 0) messages = [first];
      else if (sim.busy && leg === 1 && parts.length) messages = [{ a: mid, b: group, t, text: parts.join(' + '), kind: shares.some((_, i) => lost(i)) ? 'bad' : 'ask' }];
      else if (sim.busy && passed) messages = [{ a: group, b: db, t, text: String(passed), kind: 'ask' }];
    }
    this.draw(wires, messages);
  }
}
define('horizontal-scaling', HorizontalScalingViz);
