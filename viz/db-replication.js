// One client, one primary and two replicas. Shows the log being shipped, stale reads, catch-up, and failover with or
// without fencing. Times are examples and everything is deterministic.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const HOP = 100;                           // ms between the client and any server
export const LAG = { short: 200, long: 2000 };    // ms for a log record to reach Replica A. Replica B takes twice as long
const SCALE = 500;                                // simulated ms per second on screen

const writes = list => (list.length ? list.map(n => `write ${n}`).join(', ') : 'none');
const count = n => `${n} ${n === 1 ? 'record' : 'records'}`;

/** The simulation, with no drawing. A log is a list of write numbers, and a position is its length. */
export class DbReplication {
  constructor({ mode = 'async', lag = 'short', guarded = false, fenced = true } = {}, say = () => {}) {
    Object.assign(this, { mode, lag, guarded, fenced, speak: say });
    this.said = 0;
    this.now = 0;
    this.messages = [];
    this.made = 0;             // writes numbered so far
    this.confirmed = [];       // writes the client was told are saved
    this.seen = 0;             // the newest write the client has seen in a read
    this.lost = [];            // confirmed writes that the current primary does not have
    this.turn = 0;
    this.toggle = 0;           // which primary gets the next write, when there are two
    this.nodes = ['Server 1', 'Server 2', 'Server 3'].map((name, i) => ({ name, i, up: true, role: i ? 'replica' : 'primary', log: [], inbox: 0 }));
    this.head = this.nodes[0]; // the newest primary
  }

  say(text, kind = '') { this.said++; this.speak(text, kind); }

  get busy() { return this.messages.length > 0; }
  primaries() { return this.nodes.filter(n => n.up && n.role === 'primary'); }
  replicas() { return this.nodes.filter(n => n.up && n.role === 'replica'); }

  /** How long a record takes to reach this server: the last server is twice as far away. */
  delayTo(node) { return LAG[this.lag] * (node.i === 2 ? 2 : 1); }

  /** Writes waiting for a replica before the client may be told. */
  waiting() { return this.pendingWrites ?? []; }

  post(m, ms) { this.messages.push({ ...m, start: this.now, end: this.now + ms }); }

  write() {
    const list = this.primaries();
    const to = list.length ? list[this.toggle++ % list.length] : this.head;
    const n = ++this.made;
    this.post({ kind: 'write', to, n }, HOP);
    this.say(`The client sends write ${n} to ${to.name}.`);
    return true;
  }

  read() {
    const wanted = this.confirmed.at(-1);
    const list = this.replicas();
    let to = list.length ? list[this.turn++ % list.length] : this.head;
    if (this.guarded && wanted) to = list.find(n => n.log.includes(wanted)) ?? this.head;
    this.post({ kind: 'read', to }, HOP);
    this.say(`The client sends a read to ${to.name}.`);
    return true;
  }

  /** Sends a replica everything its primary has that it does not. */
  ship(primary, replica) {
    if (!replica.up || !primary.up || replica.role !== 'replica') return;
    const upto = primary.log.length;
    if (upto <= replica.log.length) return;
    // A stream keeps its order: a record never arrives before one sent earlier.
    const at = Math.max(this.now + this.delayTo(replica), replica.inbox);
    replica.inbox = at;
    this.messages.push({ kind: 'ship', from: primary, to: replica, entries: primary.log.slice(0, upto), start: this.now, end: at });
  }

  /** Removes records a server has and the newest primary does not. */
  rewind(node) {
    let same = 0;
    while (same < node.log.length && node.log[same] === this.head.log[same]) same++;
    const gone = node.log.splice(same);
    if (gone.length) this.say(`${node.name} has ${writes(gone)} that ${this.head.name} never had. They are thrown away, as pg_rewind would do.`, 'bad');
  }

  stopStart(i) {
    const n = this.nodes[i];
    n.up = !n.up;
    if (!n.up) {
      // Whatever was on its way to or from a stopped server is gone.
      const cut = this.messages.filter(m => m.to === n || m.from === n);
      this.messages = this.messages.filter(m => !cut.includes(m));
      for (const m of cut) if (['write', 'read', 'saved', 'value'].includes(m.kind)) this.say(`${n.name} stopped, so the client gets no answer to its ${m.kind === 'write' || m.kind === 'saved' ? 'write' : 'read'}.`, 'bad');
      const waiting = this.waiting().filter(w => w.on === n);
      this.pendingWrites = this.waiting().filter(w => w.on !== n);
      for (const w of waiting) this.say(`${n.name} stopped while write ${w.n} waited for a replica. The client cannot know if it survived.`, 'bad');
      n.inbox = 0;
      this.say(`${n.name} (${n.role}) stops.${n.role === 'primary' ? ' No writes are possible until a replica is promoted.' : ''}`, 'bad');
      return;
    }
    if (n.role === 'primary' && n !== this.head) {
      if (this.fenced) {
        n.role = 'fenced';
        this.say(`${n.name} starts again. It was fenced, so it accepts no writes. Press Rejoin to make it a replica.`);
      } else {
        this.say(`${n.name} starts again and still believes it is the primary. There are now two primaries: split brain.`, 'bad');
      }
      return;
    }
    if (n.role === 'replica') {
      this.rewind(n);
      const behind = this.head.log.length - n.log.length;
      this.say(behind ? `${n.name} starts again at position ${n.log.length} and asks for what follows: ${count(behind)} behind.` : `${n.name} starts again. It missed nothing.`);
      this.ship(this.head, n);
      // It may hold a waiting write whose confirmation was lost when it stopped.
      if (this.waiting().some(w => n.log.includes(w.n))) this.post({ kind: 'ack', from: n, to: this.head, upto: n.log.slice() }, this.delayTo(n));
    } else {
      this.say(`${n.name} starts again as the primary.`);
      for (const r of this.replicas()) this.ship(n, r);
    }
  }

  promote(i) {
    const n = this.nodes[i];
    if (!n.up || n.role !== 'replica' || this.primaries().length) return false;
    n.role = 'primary';
    this.head = n;
    // Records still on their way from the old primary no longer count.
    this.messages = this.messages.filter(m => m.kind !== 'ship');
    for (const r of this.nodes) r.inbox = 0;
    this.lost = this.confirmed.filter(w => !n.log.includes(w));
    this.say(`${n.name} is promoted at position ${n.log.length}.`, 'ok');
    this.say(this.lost.length ? `The client was told that ${writes(this.lost)} had been saved. The new primary does not have ${this.lost.length === 1 ? 'it' : 'them'}.` : 'Every write the client was told about is on the new primary.', this.lost.length ? 'bad' : 'ok');
    for (const r of this.replicas()) { this.rewind(r); this.ship(n, r); }
    return true;
  }

  rejoin(i) {
    const n = this.nodes[i];
    if (!n.up || n === this.head || !['primary', 'fenced'].includes(n.role)) return false;
    n.role = 'replica';
    this.say(`${n.name} becomes a replica of ${this.head.name}.`);
    this.rewind(n);
    this.ship(this.head, n);
    return true;
  }

  setMode(mode) {
    this.mode = mode;
    this.say(mode === 'sync' ? 'Synchronous: the primary now waits for one replica before it says "saved".' : 'Asynchronous: the primary now says "saved" without waiting for any replica.');
    if (mode === 'async') this.release(() => true);
  }

  release(ready) {
    const done = this.waiting().filter(ready);
    this.pendingWrites = this.waiting().filter(w => !done.includes(w));
    for (const w of done) this.post({ kind: 'saved', from: w.on, n: w.n }, HOP);
  }

  arrive(m) {
    const node = m.to;
    if ((m.kind === 'write' || m.kind === 'read') && !node.up) { this.say(`${node.name} is off. The client gets no answer to its ${m.kind}.`, 'bad'); return; }
    if (m.kind === 'write') {
      if (node.role !== 'primary') { this.say(`${node.name} refuses write ${m.n}: it is not a primary.`, 'bad'); return; }
      node.log.push(m.n);
      for (const r of this.replicas()) if (node === this.head) this.ship(node, r);
      if (this.mode === 'async') {
        this.say(`${node.name} saves write ${m.n} and answers at once.`);
        this.post({ kind: 'saved', from: node, n: m.n }, HOP);
      } else {
        this.pendingWrites = [...this.waiting(), { n: m.n, on: node }];
        const can = node === this.head && this.replicas().length;
        this.say(can ? `${node.name} saves write ${m.n} and waits for a replica.` : `${node.name} saves write ${m.n} but no replica can confirm it. The client is kept waiting.`, can ? '' : 'bad');
      }
    } else if (m.kind === 'ship') {
      if (node.role !== 'replica') return;
      if (m.entries.length <= node.log.length) return;
      node.log = m.entries.slice();
      this.say(`${node.name} applies the log up to position ${node.log.length}.`);
      if (this.waiting().some(w => node.log.includes(w.n))) this.post({ kind: 'ack', from: node, to: m.from, upto: node.log.slice() }, this.delayTo(node));
    } else if (m.kind === 'ack') {
      this.release(w => w.on === node && m.upto.includes(w.n));
    } else if (m.kind === 'saved') {
      this.confirmed.push(m.n);
      this.say(`The client is told: write ${m.n} is saved.`, 'ok');
    } else if (m.kind === 'read') {
      this.post({ kind: 'value', from: node, log: node.log.slice() }, HOP);
    } else {
      this.answer(m);
    }
  }

  answer({ from, log }) {
    const newest = log.at(-1) ?? 0;
    const missing = this.confirmed.filter(w => !log.includes(w));
    const back = newest < this.seen;
    this.shown = { from: from.name, newest };
    const value = newest ? `write ${newest}` : 'no writes at all';
    if (missing.length) this.say(`${from.name} answers with ${value}. It is stale: it does not have ${writes(missing)}.${back ? ' The client has now gone back in time.' : ''}`, 'bad');
    else this.say(`${from.name} answers with ${value}. It has every write the client was told about.`, 'ok');
    this.seen = Math.max(this.seen, newest);
  }

  /** Moves the clock forward, delivering messages in the order they arrive. */
  advance(ms) {
    const target = this.now + ms;
    while (this.messages.length) {
      const m = this.messages.reduce((a, b) => (b.end < a.end ? b : a));
      if (m.end > target) break;
      this.messages = this.messages.filter(x => x !== m);
      this.now = m.end;
      this.arrive(m);
    }
    this.now = this.messages.length ? target : this.now;
  }

  tick(dt) {
    const before = this.said;
    this.advance(dt * SCALE);
    return this.said > before;
  }

  /** Runs until nothing is on its way. For tests. */
  run() { while (this.busy) this.advance(HOP); }
}

class DbReplicationViz extends Viz {
  heading = 'A primary and two replicas';
  intro = 'Press Write, then press Read twice at once. Then stop the primary while records are still on their way.';
  settings = { mode: 'async', lag: 'long', guarded: false, fenced: true };

  controls() {
    const pick = (label, key, options, apply) => this.choice(label, options, this.settings[key], v => { this.settings[key] = v; this.act(() => apply(v)); });
    return [
      pick('Commit', 'mode', [['async', 'Async'], ['sync', 'Sync']], v => this.sim.setMode(v)),
      pick('Lag', 'lag', [['short', 'Short'], ['long', 'Long']], v => { this.sim.lag = v; }),
      pick('Reads', 'guarded', [[false, 'Any replica'], [true, 'Has my write']], v => { this.sim.guarded = v; }),
      pick('Old primary', 'fenced', [[true, 'Fenced'], [false, 'Not fenced']], v => { this.sim.fenced = v; }),
    ];
  }

  nodes() {
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) }, text);
    const card = (name, rows, buttons, column) => {
      const title = h('p', { class: 'viz-name' }, name), big = h('strong', {}), values = Array.from({ length: rows }, () => h('span', { class: 'viz-label' }));
      const box = h('div', { class: 'viz-node' }, title, big, values, h('div', { class: 'viz-buttons', style: column ? 'flex-direction: column' : 'flex-wrap: wrap' }, buttons));
      return { box, title, big, values, buttons };
    };
    this.el = {
      client: card('Client', 2, [button('Write', () => this.sim.write()), button('Read', () => this.sim.read())], true),
      servers: [0, 1, 2].map(i => card(`Server ${i + 1}`, 2, [
        button('Stop', () => this.sim.stopStart(i)),
        button('Promote', () => { if (!this.sim.promote(i)) this.sim.rejoin(i); }),
      ], true)),
    };
    const column = cards => h('div', { class: 'viz-column' }, cards.map(c => c.box));
    const [first, ...rest] = this.el.servers;
    return [column([this.el.client]), column([first]), column(rest)];
  }

  init() {
    this.sim = new DbReplication(this.settings, (text, kind) => this.log(text, kind));
    this.example = 0;
  }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() { return this.example++ % 3 === 0 ? this.sim.write() : this.sim.read(); }

  render() {
    const { sim, el } = this;
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const waiting = sim.waiting();
    set(el.client.big, sim.confirmed.length ? `Saved: ${sim.confirmed.length}` : 'Saved: 0');
    set(el.client.values[0], waiting.length ? `Waiting on write ${waiting.map(w => w.n).join(', ')}` : sim.confirmed.length ? `Newest saved: ${sim.confirmed.at(-1)}` : 'Nothing saved yet');
    set(el.client.values[1], sim.shown ? `Last read: ${sim.shown.newest || 'nothing'}` : 'No read yet');

    const primaries = sim.primaries();
    el.servers.forEach((node, i) => {
      const s = sim.nodes[i];
      const role = { primary: 'primary', replica: 'replica', fenced: 'fenced' }[s.role];
      set(node.title, `${s.name}: ${s.up ? role : 'stopped'}`);
      set(node.big, `Position ${s.log.length}`);
      set(node.values[0], s.log.length ? `Writes ${s.log.length > 5 ? '… ' : ''}${s.log.slice(-5).join(' ')}` : 'Log is empty');
      const behind = sim.head.log.filter(w => !s.log.includes(w)).length;
      set(node.values[1], s === sim.head ? (s.role === 'primary' ? 'Newest primary' : '') : behind ? `Behind by ${behind}` : 'Up to date');
      node.box.dataset.state = !s.up || primaries.length > 1 && s.role === 'primary' ? 'bad' : s.role === 'fenced' ? 'off' : s.role === 'primary' ? 'here' : '';
      const [stop, role2] = node.buttons;
      set(stop, s.up ? 'Stop' : 'Start');
      stop.setAttribute('aria-label', `${stop.textContent} ${s.name}`);
      const can = s.up && (s.role === 'replica' && !primaries.length ? 'Promote' : s !== sim.head && s.role !== 'replica' ? 'Rejoin' : '');
      role2.hidden = !can;
      if (can) { set(role2, can); role2.setAttribute('aria-label', `${can} ${s.name}`); }
    });

    const box = n => el.servers[n.i].box;
    const client = el.client.box;
    const wires = [
      ...(primaries.length ? primaries : [sim.head]).map(p => ({ a: client, b: box(p), off: !p.up })),
      ...sim.nodes.filter(n => n !== sim.head && n.role !== 'primary').map(n => ({ a: box(sim.head), b: box(n), off: !n.up || !sim.head.up })),
    ];
    const messages = sim.messages.map(m => {
      const t = Math.min(1, (sim.now - m.start) / (m.end - m.start || 1));
      if (m.kind === 'write') return { a: client, b: box(m.to), t, text: `write ${m.n}`, kind: 'ask' };
      if (m.kind === 'read') return { a: client, b: box(m.to), t, text: 'read', kind: 'ask' };
      if (m.kind === 'saved') return { a: box(m.from), b: client, t, text: `saved ${m.n}`, kind: 'answer' };
      if (m.kind === 'value') return { a: box(m.from), b: client, t, text: `${m.log.at(-1) ?? 'none'}`, kind: 'answer' };
      if (m.kind === 'ack') return { a: box(m.from), b: box(m.to), t, text: 'got it', kind: 'answer' };
      return { a: box(m.from), b: box(m.to), t, text: `log ${m.entries.length}`, kind: 'ask' };
    });
    this.draw(wires, messages);
  }
}
define('db-replication', DbReplicationViz);
