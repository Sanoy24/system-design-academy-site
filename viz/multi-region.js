// Three regions with users near each one. Shows where reads and writes go in three architectures, what asynchronous
// replication loses at a failover, why a returning writer must be fenced, and how last write wins drops a write.
// Latencies are example figures. Animation times are not to scale.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const REGIONS = ['va', 'fra', 'sin'];
const NAME = { va: 'Virginia', fra: 'Frankfurt', sin: 'Singapore' };
export const LOCAL = 10;                              // ms: a user to the region next to them, there and back
const RTT = { 'fra va': 90, 'fra sin': 160, 'sin va': 220 };
export const rtt = (a, b) => (a === b ? 0 : RTT[[a, b].sort().join(' ')]);
export const BACKLOG = 5000;                          // ms added to every copy when the delay is long
export const RECORDS = ['Ana', 'Ben', 'Chen'];
const HOME = { Ana: 'va', Ben: 'fra', Chen: 'sin' };
const PRIMARY = 'va';
const own = rec => `${rec}'s record`;
const list = items => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const writes = ws => `${ws.length === 1 ? 'write' : 'writes'} ${list(ws.map(w => w.id))}`;
const ms = n => `${n.toLocaleString('en')} ms`;
const moving = (from, to) => 0.6 + rtt(from, to) / 200;   // seconds on screen
const NEAR_S = 0.6;

/** The simulation, with no drawing. say(text, kind) receives the story. */
export class MultiRegion {
  constructor({ arch = 'primary', delay = 'short', sync = false, fenced = true, room = 1.5 } = {}, say = () => {}) {
    Object.assign(this, { arch, delay, sync, fenced, room, speak: say });
    this.said = 0;
    this.now = 0;              // seconds on screen
    this.made = 0;             // writes numbered so far
    this.messages = [];
    this.waiting = [];         // writes saved in one region, waiting for a second one (synchronous)
    this.confirmed = [];       // writes a user was told are saved
    this.dropped = new Set();  // writes that lost a conflict somewhere
    this.seenPairs = new Set();
    this.last = {};            // what each region's users last got
    this.writer = Object.fromEntries(RECORDS.map(r => [r, arch === 'home' ? HOME[r] : PRIMARY]));
    this.regions = Object.fromEntries(REGIONS.map(id => [id, {
      id, name: NAME[id], up: true, fenced: false, has: new Map(), credit: 0.999, inbox: {},
      // The records this region believes it may accept writes for.
      writes: new Set(RECORDS.filter(r => arch === 'every' || this.writer[r] === id)),
    }]));
  }

  say(text, kind = '') { this.said++; this.speak(text, kind); }
  get busy() { return this.messages.length > 0; }

  // ---- what is true now ----
  serving(id) { const r = this.regions[id]; return r.up && !r.fenced; }
  /** Came back and still counts itself the writer of something that has moved. */
  stale(id) { return this.arch !== 'every' && [...this.regions[id].writes].some(rec => this.writer[rec] !== id); }
  /** The region that takes the requests of the users near `origin`: the nearest one that is serving. */
  entry(origin) {
    return REGIONS.filter(id => this.serving(id)).sort((a, b) => rtt(origin, a) - rtt(origin, b))[0] ?? null;
  }
  /** How many regions' worth of users a region is serving. */
  load(id) { return REGIONS.filter(o => this.entry(o) === id).length; }
  /** The value a region holds: the write with the latest timestamp that it knows of. */
  value(id, rec) {
    let best = null;
    for (const w of this.regions[id].has.values()) if (w.rec === rec && (!best || w.id > best.id)) best = w;
    return best;
  }
  /** Confirmed writes that the writer of their record does not have. */
  get lost() {
    return this.arch === 'every' ? [] : this.confirmed.filter(w => !this.regions[this.writer[w.rec]].has.has(w.id));
  }
  /** Confirmed writes that last write wins has thrown away. */
  get overwritten() { return this.confirmed.filter(w => this.dropped.has(w.id)); }
  canPromote(id) {
    return this.arch !== 'every' && this.serving(id) && !this.stale(id)
      && RECORDS.some(rec => !this.regions[this.writer[rec]].up);
  }
  canRejoin(id) { return this.regions[id].up && this.stale(id); }

  // ---- messages ----
  post(m, seconds) { this.messages.push({ ...m, start: this.now, end: this.now + seconds }); }

  /** A user near `origin` reads or writes one record. */
  send(kind, origin, rec) {
    const n = kind === 'write' ? ++this.made : null;
    const what = kind === 'write' ? `writes ${own(rec)} (write ${n})` : `reads ${own(rec)}`;
    const entry = this.entry(origin);
    if (!entry) {
      this.last[origin] = { text: 'No answer', bad: true };
      this.say(`A user near ${NAME[origin]} ${what}. No region is serving, so there is no answer.`, 'bad');
      return true;
    }
    const op = { kind, origin, rec, entry, n, ms: LOCAL + rtt(origin, entry) };
    this.post({ type: 'request', op, to: entry }, entry === origin ? NEAR_S : moving(origin, entry));
    this.say(`A user near ${NAME[origin]} ${what}.${entry === origin ? '' : ` ${NAME[origin]} is not serving, so the request goes to ${NAME[entry]}: ${ms(op.ms)} there and back.`}`);
    return true;
  }

  write(origin, rec) { return this.send('write', origin, rec); }
  read(origin, rec) { return this.send('read', origin, rec); }

  end(op, text, bad = true) { this.last[op.origin] = { text, bad }; }

  atEntry(op) {
    const id = op.entry, r = this.regions[id], load = this.load(id);
    if (load > this.room) {
      r.credit += this.room / load;
      if (r.credit < 1) {
        this.end(op, 'Turned away');
        this.say(`${r.name} is overloaded: it serves ${load} regions' users and has room for ${this.room}. It turns this request away.`, 'bad');
        return;
      }
      r.credit -= 1;
    } else r.credit = 0.999;

    const writer = this.arch === 'every' || r.writes.has(op.rec) ? id : this.writer[op.rec];
    if (op.kind === 'read') {
      // With a home region, reads go home too, so that users see their own writes.
      if (this.arch === 'home' && writer !== id && this.serving(writer)) return this.forward(op, writer);
      const away = this.arch === 'home' && writer !== id;
      return this.answerRead(op, id, away ? `${NAME[writer]}, the home of ${own(op.rec)}, is not serving, so ${r.name} reads its own copy. ` : '');
    }
    if (writer !== id) {
      if (!this.serving(writer)) {
        this.end(op, 'Write failed');
        this.say(`${r.name} cannot save write ${op.n}: ${NAME[writer]}, which takes writes for ${own(op.rec)}, is down. Promote another region.`, 'bad');
        return;
      }
      return this.forward(op, writer);
    }
    this.save(op, id);
  }

  forward(op, writer) {
    op.via = writer;
    op.ms += rtt(op.entry, writer);
    this.post({ type: 'forward', op, from: op.entry, to: writer }, moving(op.entry, writer));
    this.say(`${NAME[op.entry]} passes the ${op.kind} on to ${NAME[writer]}, ${this.arch === 'home' ? `the home of ${own(op.rec)}` : 'the primary'}. That adds a round trip of ${ms(rtt(op.entry, writer))}.`);
  }

  atWriter(op, id) {
    if (op.kind === 'read') return this.answerRead(op, id, '');
    if (!this.regions[id].writes.has(op.rec)) {
      this.end(op, 'Write failed');
      this.say(`${NAME[id]} refuses write ${op.n}: it no longer takes writes for ${own(op.rec)}.`, 'bad');
      return;
    }
    this.save(op, id);
  }

  save(op, id) {
    const r = this.regions[id];
    const w = { id: op.n, rec: op.rec, origin: id, seen: new Set([...r.has.values()].filter(x => x.rec === op.rec).map(x => x.id)) };
    r.has.set(w.id, w);
    op.via = id;
    op.write = w;
    const others = REGIONS.filter(o => o !== id && this.serving(o));
    for (const o of others) this.copy(id, o, w);
    if (this.sync && this.arch !== 'every') {
      this.waiting.push(op);
      this.say(`${r.name} saves write ${w.id}. It will not answer until a second region has it too.`);
      this.strand();
      return;
    }
    const failed = REGIONS.some(o => o !== id && !this.serving(o));
    this.say(`${r.name} saves write ${w.id} and answers at once. ${!others.length ? 'No other region is serving, so the only copy is here.' : `The ${others.length === 1 ? 'copy' : 'copies'} to ${list(others.map(o => NAME[o]))} ${others.length === 1 ? 'is' : 'are'} still to arrive.${failed ? ' A region that is out gets none for now.' : ''}`}`);
    this.reply(op);
  }

  copy(from, to, w) {
    const target = this.regions[to];
    // One stream per pair of regions: a copy never overtakes an earlier one.
    const at = Math.max(this.now + moving(from, to) + (this.delay === 'long' ? BACKLOG / 1000 : 0), target.inbox[from] ?? 0);
    target.inbox[from] = at;
    // A copy queued behind a delayed one is delayed too.
    const lag = at > this.now + moving(from, to) + 0.01 ? BACKLOG : 0;
    this.messages.push({ type: 'copy', from, to, w, lag, start: this.now, end: at });
  }

  reply(op) {
    if (op.via !== op.entry) this.post({ type: 'back', op, from: op.via, to: op.entry }, moving(op.via, op.entry));
    else this.toUser(op);
  }

  toUser(op) {
    this.post({ type: 'answer', op, from: op.entry }, op.entry === op.origin ? NEAR_S : moving(op.entry, op.origin));
  }

  answerRead(op, id, note) {
    const got = this.value(id, op.rec);
    const missing = this.confirmed.filter(w => w.rec === op.rec && (!got || w.id > got.id));
    op.via = op.via ?? id;
    op.result = { got, missing, from: id, note };
    this.reply(op);
  }

  atUser(op) {
    if (op.kind === 'write') {
      this.confirmed.push(op.write);
      this.end(op, `Saved, ${ms(op.ms)}`, false);
      const lost = this.lost.includes(op.write), gone = this.dropped.has(op.n);
      this.say(`The user near ${NAME[op.origin]} is told that write ${op.n} is saved, after ${ms(op.ms)}.${lost ? ` But ${NAME[this.writer[op.rec]]}, the real writer, does not have it.` : gone ? ' Last write wins has already dropped it elsewhere.' : ''}`, lost || gone ? 'bad' : 'ok');
      return;
    }
    const { got, missing, from, note } = op.result;
    const bad = missing.length > 0;
    this.end(op, `${got ? `Write ${got.id}` : 'Empty'}, ${ms(op.ms)}`, bad);
    this.say(`${note}The user near ${NAME[op.origin]} reads ${got ? `write ${got.id}` : 'an empty record'} from ${NAME[from]} after ${ms(op.ms)}.${bad ? ` It is stale: ${writes(missing)} ${missing.length === 1 ? 'was' : 'were'} already confirmed.` : ''}`, bad ? 'bad' : 'ok');
  }

  atCopy({ from, to, w, lag }) {
    const r = this.regions[to];
    if (this.arch !== 'every') {
      if (r.writes.has(w.rec)) {
        this.say(`${r.name} ignores the copy of write ${w.id} from ${NAME[from]}: ${r.name} takes writes for that record itself.`, 'bad');
        return this.strand();
      }
      if (this.writer[w.rec] !== from) {
        this.say(`${r.name} refuses write ${w.id} from ${NAME[from]}, which is no longer the writer.`, 'bad');
        return this.strand();
      }
    }
    if (r.has.has(w.id)) return this.strand();
    const before = this.value(to, w.rec);
    r.has.set(w.id, w);
    if (this.arch === 'every' && before && !w.seen.has(before.id) && !before.seen.has(w.id)) this.conflict(to, before, w);
    else this.say(`${r.name} receives the copy of write ${w.id} (${own(w.rec)}).`);
    if (this.waiting.some(op => op.write === w)) this.post({ type: 'ack', from: to, to: from, w, lag }, moving(to, from));
  }

  conflict(id, a, b) {
    const [loser, winner] = a.id < b.id ? [a, b] : [b, a];
    this.dropped.add(loser.id);
    const pair = `${loser.id} ${winner.id}`;
    if (this.seenPairs.has(pair)) {
      this.say(`${NAME[id]} sees the same conflict: it keeps write ${winner.id} and drops write ${loser.id}.`, 'bad');
      return;
    }
    this.seenPairs.add(pair);
    const told = this.confirmed.includes(loser) ? ' A user was told that the dropped write was saved.' : '';
    this.say(`Conflict in ${NAME[id]}: write ${loser.id} (made in ${NAME[loser.origin]}) and write ${winner.id} (made in ${NAME[winner.origin]}) both changed ${own(a.rec)}, and neither region had seen the other's. Last write wins keeps write ${winner.id}, the later timestamp, and drops write ${loser.id}.${told}`, 'bad');
  }

  atAck({ from, to, w, lag }) {
    const op = this.waiting.find(x => x.write === w);
    if (!op) return;
    this.waiting = this.waiting.filter(x => x !== op);
    const cost = rtt(to, from) + lag;
    op.ms += cost;
    this.say(`${NAME[from]} has write ${w.id}, so ${NAME[to]} can answer. Waiting for it added ${ms(cost)}.`);
    this.reply(op);
  }

  /** Waiting writes that no second region can confirm any more end in an error. */
  strand() {
    for (const op of [...this.waiting]) {
      if (this.messages.some(m => (m.type === 'copy' || m.type === 'ack') && m.w === op.write)) continue;
      this.waiting = this.waiting.filter(x => x !== op);
      this.end(op, 'Not confirmed');
      this.say(`No second region can confirm write ${op.n}, so the user gets an error. ${NAME[op.via]} still has it, and it may spread later.`, 'bad');
    }
  }

  /** Ends the user requests that depend on a region, and says what each user is left with. */
  cut(id, why) {
    const uses = m => m.op && (m.to === id || m.from === id || m.op.entry === id || (m.op.via === id && m.type !== 'answer'));
    const hit = [...this.messages.filter(uses).map(m => m.op), ...this.waiting.filter(op => op.via === id || op.entry === id)];
    this.messages = this.messages.filter(m => !uses(m));
    this.waiting = this.waiting.filter(op => !hit.includes(op));
    for (const op of hit) {
      this.end(op, 'No answer');
      const saved = op.write && this.regions[op.write.origin].has.has(op.n);
      this.say(`${why} The user near ${NAME[op.origin]} gets no answer to ${op.kind === 'write' ? `write ${op.n}` : 'their read'}.${saved ? ` It was saved in ${NAME[op.write.origin]}, but the user cannot know that.` : ''}`, 'bad');
    }
  }

  // ---- failures ----
  fail(id) {
    const r = this.regions[id];
    if (!r.up) return false;
    r.up = false;
    r.fenced = false;
    r.credit = 0.999;
    const owned = this.arch === 'every' ? [] : RECORDS.filter(rec => this.writer[rec] === id);
    const next = this.entry(id);
    this.say(`${r.name} fails. ${next ? `Its users now go to ${NAME[next]}.` : 'No region is serving now.'}${next && owned.length ? ` No writes to ${owned.length === RECORDS.length ? 'any record' : list(owned.map(own))} until another region is promoted.` : ''}`, 'bad');
    this.cut(id, `${r.name} failed.`);
    // Copies on their way from or to it are gone. It keeps what is on its own disk.
    this.messages = this.messages.filter(m => m.from !== id && m.to !== id);
    r.inbox = {};
    for (const o of Object.values(this.regions)) delete o.inbox[id];
    this.strand();
    const only = this.confirmed.filter(w => r.has.has(w.id) && !REGIONS.some(o => o !== id && this.regions[o].has.has(w.id)));
    if (only.length) this.say(`Confirmed ${writes(only)} ${only.length === 1 ? 'exists' : 'exist'} only on ${r.name}'s disk.`, 'bad');
    const busy = next && this.load(next);
    if (busy > this.room) this.say(`${NAME[next]} now serves ${busy} regions' users but has room for ${this.room}. It will turn requests away.`, 'bad');
    return true;
  }

  restore(id) {
    const r = this.regions[id];
    if (r.up) return false;
    r.up = true;
    if (this.stale(id)) {
      if (this.fenced) {
        r.fenced = true;
        this.say(`${r.name} comes back. Another region took over its writing, so it is fenced: it serves nobody until it rejoins.`);
        return true;
      }
      this.say(`${r.name} comes back and, with no fence, still believes it takes writes. Two regions now accept writes to the same data: split brain.`, 'bad');
    } else this.say(`${r.name} comes back and serves its users again.${this.arch === 'every' ? ' Any copies the failure held up can travel now.' : ''}`, 'ok');
    this.reconcile();
    return true;
  }

  promote(id) {
    if (!this.canPromote(id)) return false;
    const r = this.regions[id];
    const moved = RECORDS.filter(rec => !this.regions[this.writer[rec]].up);
    for (const rec of moved) { this.writer[rec] = id; r.writes.add(rec); }
    this.say(`${r.name} is promoted: it now takes the writes for ${list(moved.map(own))}.`, 'ok');
    const lost = this.lost.filter(w => moved.includes(w.rec));
    this.say(lost.length ? `${r.name} does not have confirmed ${writes(lost)}. ${lost.length === 1 ? 'It is' : 'They are'} lost to users, although they were told "saved".` : `${r.name} has every confirmed write for ${moved.length === 1 ? 'that record' : 'those records'}. Nothing is lost.`, lost.length ? 'bad' : 'ok');
    this.reconcile();
    return true;
  }

  rejoin(id) {
    const r = this.regions[id];
    if (!this.canRejoin(id)) return false;
    const away = RECORDS.map(rec => this.writer[rec]).find(w => w !== id && !this.serving(w));
    if (away) {
      this.say(`${r.name} cannot rejoin yet: ${NAME[away]}, the writer it must copy from, is down.`, 'bad');
      return false;
    }
    r.fenced = false;
    for (const rec of [...r.writes]) if (this.writer[rec] !== id) r.writes.delete(rec);
    this.say(`${r.name} rejoins as a follower of the new writer, and serves its users again.`, 'ok');
    this.cut(id, `${r.name} changed its role.`);
    // What it sent as the old writer no longer counts.
    this.messages = this.messages.filter(m => m.type !== 'copy' || m.from !== id || this.writer[m.w.rec] === id);
    this.strand();
    this.reconcile();
    return true;
  }

  /** Makes every serving follower match the writer: throws away extra writes and sends what is missing. */
  reconcile() {
    for (const from of REGIONS.filter(id => this.serving(id))) {
      const source = this.regions[from];
      for (const to of REGIONS.filter(id => id !== from && this.serving(id))) {
        const r = this.regions[to];
        if (this.arch !== 'every') {
          const extra = [...r.has.values()].filter(w => this.writer[w.rec] === from && !r.writes.has(w.rec) && !source.has.has(w.id));
          for (const w of extra) r.has.delete(w.id);
          if (extra.length) this.say(`${r.name} throws away ${writes(extra)}: ${source.name}, the writer, never had ${extra.length === 1 ? 'it' : 'them'}.`, 'bad');
        }
        for (const w of source.has.values()) {
          // A region sends what it is (or believes it is) the writer of.
          if (this.arch === 'every' ? w.origin !== from : !source.writes.has(w.rec) || r.writes.has(w.rec)) continue;
          if (!r.has.has(w.id) && !this.messages.some(m => m.type === 'copy' && m.to === to && m.w === w)) this.copy(from, to, w);
        }
      }
    }
  }

  // ---- settings ----
  setDelay(delay) {
    this.delay = delay;
    this.say(delay === 'long' ? `Copies sent from now on wait in a backlog of ${ms(BACKLOG)} first.` : 'Copies sent from now on travel at once. Copies behind earlier ones on the same link still wait their turn.');
  }

  setSync(sync) {
    this.sync = sync;
    this.say(sync ? 'From now on, the writer waits for a second region before it says "saved".' : 'The writer now says "saved" without waiting for another region.');
    if (!sync) for (const op of this.waiting.splice(0)) this.reply(op);
  }

  setFenced(fenced) {
    this.fenced = fenced;
    this.say(fenced ? 'A region that returns after losing its writer role will be fenced.' : 'A region that returns after losing its writer role will not be fenced.');
  }

  setRoom(room) {
    this.room = room;
    this.say(`Each region now has room for the users of ${room} regions.`);
  }

  // ---- time ----
  arrive(m) {
    if (m.type === 'request') this.atEntry(m.op);
    else if (m.type === 'forward') this.atWriter(m.op, m.to);
    else if (m.type === 'back') this.toUser(m.op);
    else if (m.type === 'answer') this.atUser(m.op);
    else if (m.type === 'copy') this.atCopy(m);
    else this.atAck(m);
  }

  /** Moves the clock forward, delivering messages in the order they arrive. */
  advance(seconds) {
    const target = this.now + seconds;
    while (this.messages.length) {
      const m = this.messages.reduce((a, b) => (b.end < a.end ? b : a));
      if (m.end > target) break;
      this.messages = this.messages.filter(x => x !== m);
      this.now = m.end;
      this.arrive(m);
    }
    this.now = target;
  }

  tick(dt) {
    const before = this.said;
    this.advance(dt);
    return this.said > before;
  }

  /** Runs until nothing is on its way. For tests. */
  run() { while (this.busy) this.advance(0.5); }
}

// Example requests for Play and Step: [kind, region, record].
const EXAMPLES = {
  primary: [['write', 'va', 'Ana'], ['write', 'sin', 'Chen'], ['read', 'sin', 'Chen'], ['write', 'fra', 'Ben'], ['read', 'fra', 'Ana']],
  home: [['write', 'va', 'Ana'], ['write', 'sin', 'Chen'], ['write', 'sin', 'Ana'], ['read', 'fra', 'Ben'], ['read', 'va', 'Chen']],
  every: [['write', 'va', 'Ana'], ['write', 'sin', 'Ana'], ['read', 'fra', 'Ana'], ['write', 'fra', 'Ben'], ['read', 'sin', 'Ben']],
};

const ARCHS = [['primary', 'One primary'], ['home', 'Home region'], ['every', 'Write anywhere']];

class MultiRegionViz extends Viz {
  heading = 'Three regions, users near each';
  intro = 'Press Write at Singapore and watch where it goes. Or press Step to follow one event at a time.';
  settings = { arch: 'primary', delay: 'short', sync: false, fenced: true, room: 1.5 };
  record = 'Ana';

  controls() {
    const pick = (label, key, options, apply) => this.choice(label, options, this.settings[key], v => { this.settings[key] = v; this.act(() => apply(v)); });
    const note = style => h('p', { class: 'viz-label', style: `flex: 1 1 100%; ${style}` });
    this.sync = pick('Say saved', 'sync', [[false, 'At once'], [true, 'After 2nd region']], v => this.sim.setSync(v));
    this.fence = pick('Old writer', 'fenced', [[true, 'Fenced'], [false, 'Not fenced']], v => this.sim.setFenced(v));
    this.score = note('margin: 0; color: var(--strong)');
    const table = note('margin: 0');
    table.textContent = `Example round trips, not measurements: user to nearest region ${LOCAL} ms. Virginia to Frankfurt ${rtt('va', 'fra')} ms, Frankfurt to Singapore ${rtt('fra', 'sin')} ms, Virginia to Singapore ${rtt('va', 'sin')} ms.`;
    return [
      this.choice('Design', ARCHS, this.settings.arch, v => { this.settings.arch = v; this.reset(); }),
      this.choice('Whose record', RECORDS.map(r => [r, r]), this.record, v => { this.record = v; }),
      pick('Copy delay', 'delay', [['short', 'Short'], ['long', '+5 s']], v => this.sim.setDelay(v)),
      pick('Room per region', 'room', [[1.5, '1.5×'], [3, '3×']], v => this.sim.setRoom(v)),
      this.sync, this.fence, table, this.score,
    ];
  }

  nodes() {
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) }, text);
    const users = id => {
      const big = h('strong', { style: 'font-size: 1rem' }), buttons = [
        button('Write', () => this.sim.write(id, this.record)),
        button('Read', () => this.sim.read(id, this.record))];
      buttons[0].setAttribute('aria-label', `Write, from a user near ${NAME[id]}`);
      buttons[1].setAttribute('aria-label', `Read, from a user near ${NAME[id]}`);
      const box = h('div', { class: 'viz-node' }, h('p', { class: 'viz-label', style: 'margin: 0' }, `Users near ${NAME[id]}`), big, h('div', { class: 'viz-buttons' }, buttons));
      return { box, big };
    };
    const region = id => {
      const role = h('span', { class: 'viz-label' }), rows = RECORDS.map(() => h('span', { style: 'font-variant-numeric: tabular-nums' }));
      const load = h('span', { class: 'viz-label' });
      const power = button('Fail', () => (this.sim.regions[id].up ? this.sim.fail(id) : this.sim.restore(id)));
      const move = button('Promote', () => { if (!this.sim.promote(id)) this.sim.rejoin(id); });
      const box = h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, NAME[id]), role, rows, load,
        h('div', { class: 'viz-buttons', style: 'flex-direction: column' }, power, move));
      return { box, role, rows, load, power, move };
    };
    this.el = Object.fromEntries(REGIONS.map(id => [id, { users: users(id), region: region(id) }]));
    // Frankfurt sits higher than the others, so that the link from Virginia to Singapore passes under it.
    // The extra space disappears when the columns become rows on a narrow screen.
    const column = (id, style) => h('div', { class: 'viz-column', style }, this.el[id].users.box, this.el[id].region.box);
    return [column('va', 'align-self: end'),
      column('fra', 'align-self: start; padding-bottom: clamp(0px, calc((100cqi - 34rem) * 1000), 10rem)'),
      column('sin', 'align-self: end')];
  }

  init() {
    this.sim = new MultiRegion(this.settings, (text, kind) => this.log(text, kind));
    this.example = 0;
  }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() {
    if (!REGIONS.some(id => this.sim.serving(id))) return false;
    const list = EXAMPLES[this.sim.arch];
    return this.sim.send(...list[this.example++ % list.length]);
  }

  render() {
    const { sim, el } = this, every = sim.arch === 'every';
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    this.sync.hidden = this.fence.hidden = every;
    const lost = every ? sim.overwritten : sim.lost;
    set(this.score, `${every ? 'Confirmed writes dropped by last write wins' : 'Confirmed writes the writer does not have'}: ${lost.length}${lost.length ? ` (${writes(lost)})` : ''}`);

    for (const id of REGIONS) {
      const r = sim.regions[id], { users, region } = el[id];
      const last = sim.last[id];
      set(users.big, last?.text ?? 'No request yet');
      users.big.style.color = last?.bad ? 'var(--bad)' : '';
      const mine = [...r.writes];
      const role = !r.up ? 'Down' : r.fenced ? 'Fenced' : every ? 'Takes all writes'
        : !mine.length ? 'Follower' : sim.arch === 'primary' ? (sim.stale(id) ? 'Old primary' : 'Primary')
        : `${sim.stale(id) ? 'Old home' : 'Home'}: ${mine.join(', ')}`;
      set(region.role, role);
      RECORDS.forEach((rec, i) => {
        const w = sim.value(id, rec);
        set(region.rows[i], `${rec}: ${w ? `write ${w.id}` : 'empty'}`);
      });
      const load = sim.load(id);
      set(region.load, `Load ${load} of ${sim.room}`);
      region.load.style.color = load > sim.room ? 'var(--bad)' : '';
      region.box.dataset.state = !r.up || sim.stale(id) && !r.fenced || load > sim.room ? 'bad' : r.fenced ? 'off'
        : !every && mine.length ? 'here' : '';
      set(region.power, r.up ? 'Fail' : 'Restore');
      region.power.setAttribute('aria-label', `${region.power.textContent} ${r.name}`);
      const can = sim.canRejoin(id) ? 'Rejoin' : sim.canPromote(id) ? 'Promote' : '';
      region.move.hidden = !can;
      if (can) { set(region.move, can); region.move.setAttribute('aria-label', `${can} ${r.name}`); }
    }

    const user = id => el[id].users.box, box = id => el[id].region.box;
    const wires = [
      ...[['va', 'fra'], ['fra', 'sin'], ['va', 'sin']].map(([a, b]) => ({ a: box(a), b: box(b), off: !sim.serving(a) || !sim.serving(b) })),
      ...REGIONS.map(id => ({ a: user(id), b: box(id), off: !sim.serving(id) })),
      ...REGIONS.filter(id => sim.entry(id) && sim.entry(id) !== id).map(id => ({ a: user(id), b: box(sim.entry(id)) })),
    ];
    const messages = sim.messages.map(m => {
      const t = Math.min(1, (sim.now - m.start) / (m.end - m.start || 1)), { op } = m;
      const name = op && (op.kind === 'write' ? `write ${op.n}` : 'read');
      if (m.type === 'request') return { a: user(op.origin), b: box(op.entry), t, text: name, kind: 'ask' };
      if (m.type === 'forward') return { a: box(m.from), b: box(m.to), t, text: name, kind: 'ask' };
      if (m.type === 'copy') return { a: box(m.from), b: box(m.to), t, text: `copy ${m.w.id}`, kind: 'ask' };
      if (m.type === 'ack') return { a: box(m.from), b: box(m.to), t, text: `got ${m.w.id}`, kind: 'answer' };
      const text = op.kind === 'write' ? `saved ${op.n}` : op.result.got ? `write ${op.result.got.id}` : 'empty';
      return { a: box(m.type === 'back' ? m.from : op.entry), b: m.type === 'back' ? box(m.to) : user(op.origin), t, text, kind: 'answer' };
    });
    this.draw(wires, messages);
  }
}
define('multi-region', MultiRegionViz);
