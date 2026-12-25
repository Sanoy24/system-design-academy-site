// Raft in one place: the simulation used by this visualizer and by consensus.js, and the drawing of a cluster that both
// share. This file shows elections: random timeouts, terms, votes, heartbeats, crashes and a cut network.
// Checked against Figure 2 of the extended Raft paper. Left out: membership changes, log compaction and pre-vote.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

// Example times in ms. A real network is far faster than HOP compared with the timeouts.
export const HOP = 100;                     // any message, one way
export const HEARTBEAT = 500;               // between two rounds of messages from a leader
export const TIMEOUT = 1500;                // an election timeout is picked at random between this and twice this
const SAME = 2000;                         // the timeout of every server when all are the same
const SCALE = 300;                          // simulated ms per second on screen

/** A tiny seeded generator, so that every run with the same seed makes the same choices. */
const seeded = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
export const names = list => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
/** For lists that can grow long. */
const brief = list => (list.length > 6 ? names([...list.slice(0, 5), `${list.length - 5} more`]) : names(list));
const count = n => `${n} ${n === 1 ? 'entry' : 'entries'}`;
const isAre = list => `${names(list)} ${list.length === 1 ? 'is' : 'are'}`;
/** 0 is a, 25 is z, 26 is aa. */
const letter = k => (k > 25 ? letter(Math.floor(k / 26) - 1) : '') + String.fromCharCode(97 + k % 26);
export const NOOP = '-';

/**
 * The simulation, with no drawing. With timers, servers time out and leaders send heartbeats by themselves, for ever.
 * Without them, elections start only by timeout(i), and a heartbeat is sent only when it would change something, so the
 * story comes to an end.
 */
export class Raft {
  constructor({ servers = 3, seed = 1, timers = true, same = false, noop = false, delay = () => HOP } = {}, say = () => {}) {
    Object.assign(this, { timers, same, noop, delay, speak: say });
    this.random = seeded(seed * 7919);
    this.now = 0;
    this.said = 0;
    this.parts = [];
    this.messages = [];
    this.round = 0;                         // messages sent together to several servers share a round
    this.made = 0;                          // commands sent by clients so far
    this.told = [];                         // commands whose client was told "saved"
    this.terms = new Map();                 // term -> name of its leader, or null
    this.nodes = Array.from({ length: servers }, (_, i) => ({
      name: `S${i + 1}`, i, up: true, side: 0,
      term: 0, vote: null, log: [],         // on disk: these survive a crash
      role: 'follower', commit: 0, votes: new Set(), refused: new Set(), counted: 0, next: [], match: [], pending: [], redo: [], warned: 0,
      wait: 0, due: Infinity, beat: Infinity,
    }));
    this.majority = Math.floor(servers / 2) + 1;
    for (const n of this.nodes) this.resetTimer(n);
  }

  // ---- the story: one line for each event, however many things happen in it ----
  part(text, kind = '', early = 0) { this.parts.push({ text, kind, early }); }

  /** The same thing happening to several servers at the same moment becomes one sentence: `S2 votes`, `S2 and S3 vote`. */
  each(n, one, many, early = 0) {
    const same = this.parts.find(p => p.one === one);
    if (same) { same.who.push(n.name); same.text = `${names(same.who)} ${many}`; } else this.parts.push({ who: [n.name], one, text: `${n.name} ${one}`, kind: '', early });
  }

  event(run) {
    this.parts = [];
    run();
    if (!this.parts.length) return;
    this.parts.sort((a, b) => b.early - a.early); // who gives up a role comes before what they do next
    const kinds = this.parts.map(p => p.kind);
    this.said++;
    this.speak(this.parts.map(p => p.text).join(' '), kinds.includes('bad') ? 'bad' : kinds.includes('ok') ? 'ok' : '');
  }

  // ---- questions ----
  others(n) { return this.nodes.filter(o => o !== n); }
  reach(a, b) { return a.up && b.up && a.side === b.side; }
  leaders() { return this.nodes.filter(n => n.up && n.role === 'leader'); }
  /** The up leader with the highest term. Another one may not have heard of it yet. */
  get leader() { return this.leaders().sort((a, b) => b.term - a.term)[0]; }
  get cut() { return new Set(this.nodes.map(n => n.side)).size > 1; }
  /** The size of the largest group of servers that can talk to each other. */
  get group() { return Math.max(...[0, 1].map(side => this.nodes.filter(n => n.up && n.side === side).length)); }
  get able() { return this.group >= this.majority; }
  lastTerm(log) { return log.at(-1)?.term ?? 0; }

  /** Who will not hear a message that n sends to everyone. */
  unheard(n) {
    const cut = this.others(n).filter(o => o.up && o.side !== n.side), down = this.others(n).filter(o => !o.up);
    if (cut.length) this.part(`${isAre(cut.map(o => o.name))} across the cut.`);
    if (down.length) this.part(`${isAre(down.map(o => o.name))} down.`);
  }

  // ---- time and messages ----
  resetTimer(n) {
    n.wait = this.same ? SAME : TIMEOUT + Math.round(this.random() * TIMEOUT);
    n.due = this.timers ? this.now + n.wait : Infinity;
  }

  post(from, to, m) { this.messages.push({ ...m, from, to, lost: from.side !== to.side, round: this.round, start: this.now, end: this.now + this.delay() }); }

  /** Without timers: the followers that the leader's next heartbeat would change. */
  behind(l) {
    const talking = f => this.messages.some(m => !m.lost && ((m.from === l && m.to === f && m.kind === 'append') || (m.from === f && m.to === l && m.kind === 'appended')));
    return this.others(l).filter(f => this.reach(l, f) && !talking(f)
      && (f.term !== l.term || f.role === 'candidate' || l.match[f.i] < l.log.length || f.commit < l.commit));
  }

  /** The next thing that will happen by itself: { at, run }, or null. */
  upcoming() {
    let best = null;
    const offer = (at, run) => { if (at < (best?.at ?? Infinity)) best = { at, run }; };
    for (const m of this.messages) offer(m.end, () => this.receive(m));
    for (const n of this.nodes) {
      if (!n.up) continue;
      if (n.role !== 'leader') offer(n.due, () => this.campaign(n));
      else if (this.timers) offer(n.beat, () => this.heartbeat(n, this.others(n)));
      else if (this.behind(n).length) offer(Math.max(n.beat, this.now), () => this.heartbeat(n, this.behind(n)));
    }
    return best;
  }

  get busy() { return this.timers ? this.messages.length > 0 || this.nodes.some(n => n.up) : this.upcoming() !== null; }

  /** Moves time on by dt seconds on screen, or up to the first event with a line in the story. True if there was one. */
  tick(dt) {
    const target = this.now + dt * SCALE, before = this.said;
    for (;;) {
      const e = this.upcoming();
      if (!e) return false;
      if (e.at > target) { this.now = target; return false; }
      this.now = e.at;
      this.event(e.run);
      if (this.said > before) return true;
    }
  }

  /** For tests and prepared starts: runs until nothing is left to happen, or for a number of events. */
  run(limit = 10000) {
    for (let e; limit-- > 0 && (e = this.upcoming());) { this.now = e.at; this.event(e.run); }
  }

  /** Delivers a message, together with the rest of its round if they arrive at the same moment. */
  receive(first) {
    const { kind, end } = first, out = kind === 'ask' || kind === 'append';
    const round = this.messages.filter(m => m.kind === kind && m.end === end && (out ? m.round === first.round : m.to === first.to));
    this.messages = this.messages.filter(m => !round.includes(m));
    const heard = round.filter(m => !m.lost && m.to.up);
    const run = { ask: this.onAsk, vote: this.onVote, append: this.onAppend, appended: this.onAppended }[kind];
    for (const m of heard) run.call(this, m.to, m);
    if (heard.length && kind === 'vote') this.tally(first.to);
    if (heard.length && kind === 'appended') { this.repair(first.to); this.count(first.to); }
  }

  // ---- elections ----
  /** A higher term always wins: whoever sees one becomes a follower in it. */
  adopt(n, term) {
    const { role, term: old } = n;
    Object.assign(n, { term, vote: null, role: 'follower', beat: Infinity });
    if (role === 'follower') return;
    if (role === 'leader') this.part(`${n.name} sees term ${term}, higher than its own ${old}, and stops being leader.`, '', 1);
    else this.each(n, `sees the higher term ${term} and gives up its election for term ${old}.`, `see the higher term ${term} and give up their elections for term ${old}.`, 1);
    if (role === 'leader') { this.resetTimer(n); this.abandon(n); }
  }

  /** Clients still waiting for an answer from this server will not get one. */
  abandon(n) {
    if (n.pending.length) this.part(`Whoever sent ${brief(n.pending)} gets no answer: the outcome is unknown to them.`, 'bad', 1);
    n.pending = [];
  }

  campaign(n, forced = false) {
    if (n.role === 'candidate') this.part(`${n.name} did not win term ${n.term}. ${forced ? 'You make its timer run out again.' : 'Its timer runs out again.'}`);
    else this.part(forced ? `You make ${n.name}'s election timer run out.` : `${n.name} has not heard from a current leader for ${(n.wait / 1000).toFixed(1)} s, and its election timer runs out.`);
    n.term++;
    Object.assign(n, { role: 'candidate', vote: n, votes: new Set([n]), refused: new Set(), counted: 1 });
    this.resetTimer(n);
    if (!this.terms.has(n.term)) this.terms.set(n.term, null);
    this.part(`It moves to term ${n.term}, votes for itself and asks the others for votes.`);
    this.unheard(n);
    this.round++;
    for (const o of this.others(n)) this.post(n, o, { kind: 'ask', term: n.term, last: n.log.length, lastTerm: this.lastTerm(n.log) });
  }

  onAsk(n, m) {
    const c = m.from;
    if (m.term > n.term) this.adopt(n, m.term);
    const mine = this.lastTerm(n.log);
    let yes = false;
    if (m.term < n.term) this.each(n, `refuses ${c.name}'s request for term ${m.term}: it has moved on to term ${n.term}.`, `refuse ${c.name}'s request for term ${m.term}: they have moved on to term ${n.term}.`);
    else if (n.vote && n.vote !== c) {
      const own = n.vote === n;
      this.each(n, `refuses ${c.name}: it has already voted for ${own ? 'itself' : n.vote.name} in term ${n.term}.`, `refuse ${c.name}: they have already voted for ${own ? 'themselves' : n.vote.name} in term ${n.term}.`);
    } else if (mine > m.lastTerm || (mine === m.lastTerm && n.log.length > m.last)) {
      const at = `at entry ${n.log.length} (term ${mine}), and ${c.name}'s ${m.last ? `ends at entry ${m.last} (term ${m.lastTerm})` : 'is empty'}.`;
      this.each(n, `refuses ${c.name}: its own log is more up to date. It ends ${at}`, `refuse ${c.name}: their own logs are more up to date. They end ${at}`);
    } else {
      yes = true;
      n.vote = c;
      this.resetTimer(n);
      this.each(n, `votes for ${c.name} in term ${n.term}, and saves that to disk before it answers.`, `vote for ${c.name} in term ${n.term}, and save that to disk before they answer.`);
    }
    this.post(n, c, { kind: 'vote', term: n.term, yes });
  }

  onVote(n, m) {
    if (m.term > n.term) { this.adopt(n, m.term); return; }
    if (n.role !== 'candidate' || m.term !== n.term) return;
    (m.yes ? n.votes : n.refused).add(m.from);
  }

  tally(n) {
    if (n.role !== 'candidate' || n.votes.size + n.refused.size === n.counted) return;
    n.counted = n.votes.size + n.refused.size;
    const all = this.nodes.length;
    if (all - n.refused.size < this.majority) this.part(`${n.refused.size} of ${all} servers have refused ${n.name}, so it can no longer win term ${n.term}. It waits for a leader, or for its next timeout.`, 'bad');
    else if (n.votes.size < 2) this.part(`${n.name} has only its own vote so far.`);
    else if (n.votes.size < this.majority) this.part(`${n.name} has ${n.votes.size} votes, its own included. It needs ${this.majority} of ${this.nodes.length}.`);
    else this.lead(n);
  }

  lead(n) {
    this.part(`${n.name} has ${n.votes.size} of ${this.nodes.length} votes, a majority. It leads term ${n.term}, and tells the others at once.`, 'ok');
    n.role = 'leader';
    n.due = Infinity;
    n.warned = 0;
    n.redo = [];
    this.terms.set(n.term, n.name);
    this.nodes.forEach((o, i) => { n.next[i] = n.log.length + 1; n.match[i] = 0; });
    for (const o of this.leaders()) {
      if (o.term < n.term) this.part(`${o.name} still thinks it leads, in term ${o.term}. It will step down when it hears of term ${n.term}.`);
      if (o.term > n.term) this.part(`But ${o.name} already leads the later term ${o.term}, so ${n.name} will step down when it hears of that.`);
    }
    if (this.noop) {
      n.log.push({ term: n.term, cmd: NOOP });
      this.part(`It also adds an entry that does nothing, entry ${n.log.length} of term ${n.term}.`);
    }
    this.spread(n, this.others(n));
  }

  // ---- the log ----
  spread(l, to) {
    this.round++;
    for (const f of to) {
      const prev = l.next[f.i] - 1;
      this.post(l, f, { kind: 'append', term: l.term, prev, prevTerm: prev ? l.log[prev - 1].term : 0, entries: l.log.slice(prev), commit: l.commit });
    }
    l.beat = this.now + HEARTBEAT;
  }

  heartbeat(l, to) {
    if (this.timers) { this.part(`${l.name} sends a heartbeat for term ${l.term}.`); this.unheard(l); }
    else this.part(`${l.name}'s next heartbeat goes out. It matters to ${names(to.map(f => f.name))}.`);
    this.spread(l, to);
  }

  onAppend(n, m) {
    const l = m.from, reply = (yes, match = 0) => this.post(n, l, { kind: 'appended', term: n.term, yes, prev: m.prev, match });
    if (m.term < n.term) {
      this.each(n, `refuses ${l.name}'s message: it is from term ${m.term}, and this is already term ${n.term}.`, `refuse ${l.name}'s message: it is from term ${m.term}, and this is already term ${n.term}.`);
      return reply(false);
    }
    if (m.term > n.term) this.adopt(n, m.term);
    if (n.role === 'candidate') { n.role = 'follower'; this.each(n, `hears that ${l.name} leads term ${n.term}, stops asking for votes and follows it.`, `hear that ${l.name} leads term ${n.term}, stop asking for votes and follow it.`); }
    this.resetTimer(n);
    const there = m.prev ? n.log[m.prev - 1] : null;
    if (m.prev && there?.term !== m.prevTerm) {
      const why = `${l.name}'s message continues after entry ${m.prev} (term ${m.prevTerm})`, own = there ? `an entry ${m.prev} from term ${there.term}` : n.log.length ? `only ${count(n.log.length)}` : 'an empty log';
      this.each(n, `refuses: ${why}, but it has ${own}.`, `refuse: ${why}, but they have ${own}.`);
      return reply(false);
    }
    // Only a real conflict removes entries: a late, shorter message must not cut the log.
    const fresh = m.entries.findIndex((e, i) => n.log[m.prev + i]?.term !== e.term);
    if (fresh >= 0) {
      const at = m.prev + fresh, gone = n.log.splice(at), added = m.entries.slice(fresh);
      const list = (es, from) => (es.length > 3 ? `entries ${from + 1} to ${from + es.length}` : names(es.map((e, i) => `${this.show(e)} (entry ${from + i + 1}, term ${e.term})`)));
      if (gone.length) {
        const what = `away ${list(gone, at)}: ${l.name} has a different entry ${at + 1}. ${gone.length === 1 ? 'It had' : 'They had'} not been committed.`;
        this.each(n, `throws ${what}`, `throw ${what}`);
      }
      n.log.push(...added);
      this.each(n, `saves ${list(added, at)} to disk and answers yes.`, `save ${list(added, at)} to disk and answer yes.`);
    }
    const match = m.prev + m.entries.length, commit = Math.min(m.commit, match);
    if (commit > n.commit) {
      n.commit = commit;
      this.each(n, `learns that its log is committed up to entry ${commit}.`, `learn that their logs are committed up to entry ${commit}.`);
    }
    reply(true, match);
  }

  show(e) { return e.cmd === NOOP ? 'the no-op' : e.cmd; }

  onAppended(l, m) {
    const f = m.from;
    if (m.term > l.term) { this.adopt(l, m.term); return; }
    if (l.role !== 'leader' || m.term !== l.term) return;
    if (!m.yes) {
      if (l.next[f.i] - 1 !== m.prev || l.match[f.i] >= m.prev) return; // an answer to an older message
      l.next[f.i]--;
      l.redo.push(f);
      return;
    }
    l.match[f.i] = Math.max(l.match[f.i], m.match);
    l.next[f.i] = l.match[f.i] + 1;
  }

  /** Tries again, one entry earlier, with the followers whose logs did not fit. */
  repair(l) {
    const list = l.role === 'leader' ? l.redo : [], { beat } = l;
    l.redo = [];
    if (!list.length) return;
    for (const next of new Set(list.map(f => l.next[f.i]))) {
      const to = names(list.filter(f => l.next[f.i] === next).map(f => f.name));
      this.part(`${l.name} goes back one entry for ${to} and sends again, now ${next > 1 ? `after entry ${next - 1} (term ${l.log[next - 2].term})` : 'from the start of the log'}.`);
    }
    this.spread(l, list);
    l.beat = beat; // a repair does not put off the next heartbeat
  }

  /** A leader commits by counting copies, but only entries of its own term. Earlier ones are then committed with them. */
  count(l) {
    if (l.role !== 'leader') return;
    const holders = i => this.nodes.filter(n => n === l || l.match[n.i] >= i).map(n => n.name);
    let at = l.log.length;
    while (at > l.commit && holders(at).length < this.majority) at--;
    if (at <= l.commit) return;
    const { term } = l.log[at - 1], where = `Entry ${at} has now reached ${names(holders(at))}: ${holders(at).length} of ${this.nodes.length} servers`;
    if (term !== l.term) {
      if (l.warned !== at) this.part(`${where}. But it is from term ${term} and ${l.name} leads term ${l.term}, so ${l.name} may not commit it by counting copies.`, 'bad');
      l.warned = at;
      return;
    }
    const done = l.log.slice(l.commit, at), older = done.some(e => e.term !== l.term);
    l.commit = at;
    const saved = l.pending.filter(cmd => done.some(e => e.cmd === cmd));
    l.pending = l.pending.filter(cmd => !saved.includes(cmd));
    this.told.push(...saved);
    this.part(`${where}, a majority. ${l.name} marks its log as committed up to entry ${at}${older ? ', the entries from earlier terms included' : ''}${saved.length ? `, and tells the client that ${brief(saved)} ${saved.length === 1 ? 'is' : 'are'} saved` : ''}.`, 'ok');
  }

  // ---- what the learner can do ----
  /** A client sends a new command to server i, or to the newest leader. */
  write(i = this.leader?.i) {
    const l = this.nodes[i];
    if (!l?.up || l.role !== 'leader') { this.event(() => this.part('No server is leader at the moment, so nobody can take the write.', 'bad')); return false; }
    this.event(() => {
      const cmd = letter(this.made++);
      l.log.push({ term: l.term, cmd });
      l.pending.push(cmd);
      this.part(`${l.name} takes ${cmd} as entry ${l.log.length} of its log, in term ${l.term}. It saves it and sends it to the others.`);
      this.unheard(l);
      this.spread(l, this.others(l));
    });
    return true;
  }

  timeout(i) {
    const n = this.nodes[i];
    if (!n.up || n.role === 'leader') return false;
    this.event(() => this.campaign(n, true));
    return true;
  }

  crash(i) {
    const n = this.nodes[i], could = this.able;
    if (!n.up) return false;
    this.event(() => {
      this.part(`${n.name}${n.role === 'follower' ? '' : ` (${n.role} of term ${n.term})`} crashes. Its term, its vote and its log are safe on its disk.`, n.role === 'leader' ? 'bad' : '');
      Object.assign(n, { up: false, role: 'follower', commit: 0, votes: new Set(), refused: new Set(), due: Infinity, beat: Infinity });
      this.abandon(n);
      this.stuck(could);
    });
    return true;
  }

  restart(i) {
    const n = this.nodes[i];
    if (n.up) return false;
    this.event(() => {
      n.up = true;
      this.resetTimer(n);
      this.part(`${n.name} starts again as a follower. It reads its term (${n.term}), its vote and its log (${count(n.log.length)}) from disk.${n.log.length ? ' It has to hear from a leader which entries are committed.' : ''}`);
    });
    return true;
  }

  /** Moves a server to the other side of the cut in the network. */
  move(i) {
    const n = this.nodes[i], could = this.able;
    this.event(() => {
      n.side = 1 - n.side;
      for (const m of this.messages) if (m.from.side !== m.to.side) m.lost = true;
      const side = s => names(this.nodes.filter(o => o.side === s).map(o => o.name));
      this.part(this.cut ? `The network is cut: ${side(0)} on side A, ${side(1)} on side B. Nothing gets across.` : 'The network is whole again.');
      this.stuck(could);
    });
  }

  stuck(could) {
    if (could && !this.able) this.part(`The largest group of servers that can talk to each other is now ${this.group}. An election needs ${this.majority} votes, and a write needs ${this.majority} copies.`, 'bad');
  }
}

// ---- drawing ----
const SLOTS = { 3: [0, null, 1, 2, null], 5: [0, 1, 2, 3, 4] }; // which server each of the five cards shows

/** Cards, wires and messages for a Raft cluster of three or five servers. */
export class ClusterViz extends Viz {
  /** Extra lines inside a card, and how to fill them: { els, fill(node) }. */
  inside() { return { els: [], fill() {} }; }

  nodes() {
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) }, text);
    this.cards = [0, 1, 2, 3, 4].map(slot => {
      const at = run => () => run(this.sim.nodes[SLOTS[this.sim.nodes.length][slot]]);
      const title = h('p', { class: 'viz-name' }), term = h('strong', {}), side = h('span', { class: 'viz-label' }), more = this.inside();
      const power = button('Crash', at(n => (n.up ? this.sim.crash(n.i) : this.sim.restart(n.i))));
      const cut = button('Cut', at(n => this.sim.move(n.i)));
      const act = button('Time out', at(n => (n.role === 'leader' ? this.sim.write(n.i) : this.sim.timeout(n.i))));
      const box = h('div', { class: 'viz-node', style: 'min-width: 0' }, title, term, more.els, side, h('div', { class: 'viz-buttons', style: 'flex-wrap: wrap' }, power, cut, act));
      return { box, title, term, side, more, power, cut, act };
    });
    this.columns = [[0, 1], [2], [3, 4]].map(list => h('div', { class: 'viz-column' }, list.map(i => this.cards[i].box)));
    return this.columns;
  }

  /** With three servers the middle one moves down (or right, on a phone), so that the other two can see each other. */
  arrange() {
    const three = this.sim.nodes.length === 3;
    this.columns.forEach((c, i) => {
      c.style.alignSelf = three ? 'start' : '';
      c.style.margin = !three ? '' : i === 1 ? 'max(0px, 20rem - 100%) 0 0 max(0px, 100% - 11rem)' : '0 max(0px, 100% - 11rem) 0 0';
    });
    this.cards.forEach((c, slot) => { c.box.hidden = SLOTS[this.sim.nodes.length][slot] === null; });
  }

  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }

  render() {
    const { sim } = this, set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    const of = {}, newest = sim.leader;
    this.cards.forEach((c, slot) => {
      const n = sim.nodes[SLOTS[sim.nodes.length][slot]];
      if (!n) return;
      of[n.name] = c.box;
      const old = n.up && n.role === 'leader' && n !== newest;
      set(c.title, `${n.name}: ${!n.up ? 'down' : old ? 'old leader' : n.role}`);
      set(c.term, `Term ${n.term}`);
      c.side.hidden = !sim.cut;
      set(c.side, `Side ${n.side ? 'B' : 'A'}`);
      c.more.fill(n);
      c.box.dataset.state = !n.up || old ? 'bad' : n.role === 'leader' ? 'here' : '';
      set(c.power, n.up ? 'Crash' : 'Restart');
      c.power.setAttribute('aria-label', `${c.power.textContent} ${n.name}`);
      set(c.cut, n.side ? 'Join' : 'Cut');
      c.cut.setAttribute('aria-label', n.side ? `Move ${n.name} back to side A of the network` : `Move ${n.name} to side B of a cut network`);
      set(c.act, n.role === 'leader' ? 'Write' : 'Time out');
      c.act.setAttribute('aria-label', n.role === 'leader' ? `Send a write to ${n.name}` : `Make the election timer of ${n.name} run out`);
      c.act.setAttribute('aria-disabled', !n.up);
    });
    const wires = sim.nodes.filter(n => n.up && n.role !== 'follower').flatMap(n => sim.others(n).map(o => ({ a: of[n.name], b: of[o.name], off: !sim.reach(n, o) })));
    this.draw(wires, sim.messages.map(m => {
      const t = Math.min(1, (sim.now - m.start) / (m.end - m.start || 1));
      const text = { ask: 'vote?', vote: m.yes ? 'yes' : 'no', append: m.entries?.length ? `+${m.entries.map(e => e.cmd).join('')}` : m.commit && !sim.timers ? `commit ${m.commit}` : 'beat', appended: m.yes ? 'ok' : 'no' }[m.kind];
      const refusal = m.yes === false;
      // A message that cannot cross the cut stops halfway.
      return { a: of[m.from.name], b: of[m.to.name], t: m.lost ? t / 2 : t, text, kind: m.lost || refusal ? 'bad' : m.kind === 'ask' || m.kind === 'append' ? 'ask' : 'answer' };
    }));
  }
}

class LeaderElectionViz extends ClusterViz {
  heading = 'Electing a leader';
  intro = 'Press Step to follow one event at a time, or Play to let time run. The buttons act at the moment you press them.';
  settings = { servers: 5, same: false };

  controls() {
    this.history = h('p', { class: 'viz-label', style: 'flex: 1 1 100%; margin: 0' });
    return [
      this.choice('Servers', [[3, '3'], [5, '5']], this.settings.servers, v => { this.settings.servers = v; this.reset(); }),
      this.choice('Timeouts', [[false, 'Random'], [true, 'All the same']], this.settings.same, v => { this.settings.same = v; this.sim.same = v; }),
      this.history,
    ];
  }

  inside() {
    const [vote, timer, log] = ['', '', ''].map(() => h('span', { class: 'viz-label' }));
    const set = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    return {
      els: [vote, timer, log],
      fill: n => {
        set(vote, n.vote ? `Voted for ${n.vote === n ? 'itself' : n.vote.name}` : 'No vote yet');
        set(timer, !n.up ? 'No timer' : n.role === 'leader' ? 'Sends heartbeats' : `Timer ${(Math.max(0, n.due - this.sim.now) / 1000).toFixed(1)} s`);
        set(log, n.log.length ? `Log ${n.log.length} (term ${n.log.at(-1).term})` : 'Log is empty');
      },
    };
  }

  init() {
    this.sim = new Raft({ ...this.settings, seed: 326 }, (text, kind) => this.log(text, kind));
    this.arrange();
  }

  render() {
    super.render();
    const list = [...this.sim.terms].sort((a, b) => a[0] - b[0]).slice(-5).map(([t, name]) => `term ${t}: ${name ?? 'nobody'}`);
    const text = list.length ? `Who won: ${list.join(', ')}` : 'Who won: no election yet';
    if (this.history.textContent !== text) this.history.textContent = text;
  }
}
define('leader-election', LeaderElectionViz);
