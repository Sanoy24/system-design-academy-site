// One transfer over three databases, run as two-phase or three-phase commit. Shows each party's disk beside its state,
// recovery from that disk, participants in doubt, cooperative termination, and what a split network does to 3PC.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

const IDS = ['A', 'B', 'C'];
// Seconds on screen, not to scale. The trips differ so that messages arrive one after another.
const TRIP = { A: 1, B: 1.25, C: 1.5 }, WRITE = 0.8, SILENCE = 1.5;
const AMOUNT = 30;
const OPEN = ['prepared', 'precommitted'], FINAL = ['committed', 'aborted'];
const list = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const be = names => `${list(names)} ${names.length > 1 ? 'are' : 'is'}`;
const does = (names, one, many) => `${list(names)} ${names.length > 1 ? many : one}`;

/**
 * The simulation, with no drawing. protocol: '2pc' or '3pc'. no: the participant that votes no, or null.
 * say(text, kind) receives the story. Everything except `say` is plain data, so that a test can copy a state.
 * One event happens at a time. A timeout comes only when nothing is on its way, so it never fires too early.
 */
export class TwoPhaseCommit {
  constructor({ protocol = '2pc', no = null } = {}, say = () => {}) {
    Object.assign(this, { protocol, no, say, number: 0, split: false });
    this.fresh();
  }

  fresh() {
    // state is null while a participant is off. back: it has crashed and returned during this transfer.
    this.parts = Object.fromEntries(IDS.map(id => [id, { up: true, state: 'idle', log: [], back: false, lead: null }]));
    // phase: idle, voting, pre, commit, abort, end, or asking (3PC, after a restart without a decision).
    this.co = { up: true, phase: 'idle', votes: {}, ready: {}, told: {}, log: [], todo: null };
    Object.assign(this, { messages: [], wait: 0, waited: {}, doomed: false, broken: false });
  }

  get three() { return this.protocol === '3pc'; }
  get started() { return this.number > 0; }
  get busy() { return this.messages.length > 0 || !!this.co.todo || !!this.quiet(); }
  get whole() { return !this.split && this.co.up && IDS.every(id => this.parts[id].up); }
  get canStart() { return this.whole && !this.busy; }
  get over() { return this.started && !this.busy && IDS.every(id => this.final(id)); }

  // ---- facts about the parties ----
  side(who) { return who === 'B' || who === 'C' ? 1 : 0; }
  area(who) { return this.split ? this.side(who) : 0; }
  up(who) { return who === 'co' ? this.co.up : this.parts[who].up; }
  linked(a, b) { return !this.split || this.side(a) === this.side(b); }
  reach(a, b) { return this.up(a) && this.up(b) && this.linked(a, b); }
  name(who) { return who === 'co' ? 'the coordinator' : who; }
  /** What the disk says, also while the participant is off. */
  final(id) { return ending(this.parts[id].log); }
  open(id) { return OPEN.includes(this.parts[id].state); }
  locked(id) { return this.open(id) || this.parts[id].state === 'working'; }
  /** The coordinator can be reached and may speak about the outcome. */
  leads(id) { return this.reach('co', id) && this.co.phase !== 'asking'; }

  // ---- telling the story ----
  event(run) {
    this.text = [];
    this.kind = '';
    run();
    const yes = IDS.filter(id => this.final(id) === 'committed'), no = IDS.filter(id => this.final(id) === 'aborted');
    if ((yes.length || this.co.log.includes('commit')) && no.length && !this.broken) {
      this.broken = true;
      this.part(`The guarantee is broken: ${yes.length ? `${list(yes)} committed` : 'the coordinator decided commit'}, but ${list(no)} aborted. Neither can be undone.`, 'bad');
    }
    const { text, kind } = this;
    delete this.text;
    delete this.kind;
    this.wait = 0;
    if (text.length) this.say(text.join(' '), kind);
  }

  part(text, kind = '') {
    this.text.push(text);
    if (kind === 'bad' || !this.kind) this.kind = kind;
  }

  // ---- time ----
  tick(dt) {
    const { co } = this;
    if (!this.messages.length && !co.todo) {
      const act = this.quiet();
      if (!act || (this.wait += dt) < SILENCE) return false;
      this.event(act);
      return true;
    }
    for (const m of this.messages) m.p += dt / TRIP[m.to === 'co' ? m.from : m.to];
    if (co.todo && (co.todo.p += dt / WRITE) >= 1) {
      const { what } = co.todo;
      co.todo = null;
      this.event(() => this[what]());
      return true;
    }
    const m = this.messages.find(x => x.p >= 1); // one event at a time
    if (!m) return false;
    this.messages.splice(this.messages.indexOf(m), 1);
    this.event(() => this.arrive(m));
    return true;
  }

  send(from, to, what, more = {}) { this.messages.push({ from, to, what, p: 0, lost: !this.linked(from, to), ...more }); }

  arrive(m) {
    const { from, to, what } = m;
    if (m.lost) this.part(`The network is split. The message ${label(m)} from ${this.name(from)} does not get to ${this.name(to)}.`, 'bad');
    else if (!this.up(to)) this.part(`${to === 'co' ? 'The coordinator' : to} is off. The message ${label(m)} from ${this.name(from)} reaches nobody.`, 'bad');
    else if (to === 'co') this.hear(from, what, m);
    else if (what === 'state') this.answered(to, from, m);
    else if (what === 'ready') this.confirmed(to, from);
    else if (what === 'state?') this.asked(to, from);
    else if (what === 'prepare') this.prepare(to);
    else if (what === 'pre') this.precommit(to, from);
    else this.finish(to, from, what);
  }

  // ---- a participant ----
  write(id, record) {
    const p = this.parts[id];
    p.log.push(record);
    p.state = record;
    if (FINAL.includes(record)) p.lead = null;
  }

  prepare(id) {
    const { state } = this.parts[id];
    if (state !== 'working') this.part(`${id} has already ${state}, so it votes no.`, 'bad');
    else if (this.no === id) {
      this.write(id, 'aborted');
      this.part(`${id} checks its part, and a rule of its database forbids the change. It aborts, releases its locks and votes no.`, 'bad');
    } else {
      this.write(id, 'prepared');
      this.part(`${id} checks its part and forces "prepared" to its disk. Only then does it vote yes. It is now in doubt, and keeps its locks.`);
    }
    this.send(id, 'co', this.parts[id].state === 'prepared' ? 'yes' : 'no');
  }

  precommit(id, from) {
    const { state } = this.parts[id];
    if (FINAL.includes(state)) {
      this.part(`${id} gets PRE-COMMIT from ${this.name(from)}, but it has already ${state}. It answers that.`, state === 'aborted' ? 'bad' : '');
      this.send(id, from, 'state', { state, back: this.parts[id].back });
      return;
    }
    if (state === 'prepared') {
      this.write(id, 'precommitted');
      this.part(`${id} gets PRE-COMMIT and forces "precommitted" to its disk. It now knows that all have voted yes. It confirms, and keeps its locks.`);
    } else this.part(`${id} is already precommitted. It confirms again.`);
    this.send(id, from, 'ready');
  }

  /** what: 'commit' or 'abort'. Only a commit is confirmed, and only to the coordinator. */
  finish(id, from, what) {
    const { state, back } = this.parts[id], done = what === 'commit' ? 'committed' : 'aborted';
    if (state === done) this.part(`${id} has already ${done}. The message changes nothing.`);
    else if (FINAL.includes(state)) this.part(`${id} is told to ${what} by ${this.name(from)}, but it has already ${state}. A decision is final.`, 'bad');
    else {
      this.write(id, done);
      this.part(what === 'commit' ? `${id} forces "committed" to its disk and releases its locks.` : `${id} writes "aborted" to its disk, undoes its changes and releases its locks.`, what === 'commit' ? 'ok' : '');
    }
    if (what !== 'commit' || from !== 'co') return;
    if (state === 'aborted') this.send(id, 'co', 'state', { state, back });
    else this.send(id, 'co', 'done');
  }

  asked(id, from) {
    const p = this.parts[id], who = this.name(from);
    if (p.state === 'working') {
      this.write(id, 'aborted');
      this.part(`${id} is asked by ${who} and has not voted yet, so there was no commit. It aborts now, releases its locks, and answers "aborted".`);
    } else this.part(`${id} answers ${who}: "${p.state}".`);
    this.send(id, from, 'state', { state: p.state, back: p.back });
  }

  // ---- a participant in doubt takes over ----
  others(id) { return IDS.filter(o => o !== id && this.reach(id, o)); }
  sign(states) { return Object.keys(states).sort().map(id => `${id} ${states[id].state} ${states[id].back}`).join(); }
  situation(id) { return this.sign(Object.fromEntries([id, ...this.others(id)].map(o => [o, this.parts[o]]))); }

  takeOver(id) {
    const others = this.others(id), p = this.parts[id];
    const cannot = this.reach('co', id) ? `The coordinator does not know the outcome either.` : `${id} hears nothing from the coordinator.`;
    p.lead = { stage: 'ask', asked: others, answers: {}, wait: [] };
    if (!others.length) { this.part(cannot); this.conclude(id); return; }
    this.part(`${cannot} ${id} is in doubt, so it ${this.three ? 'becomes the new coordinator and asks' : 'asks'} ${list(others)}: "what is your state?"`);
    for (const o of others) this.send(id, o, 'state?');
  }

  answered(id, from, m) {
    const { lead } = this.parts[id];
    if (!lead) { this.part(`${id} gets the answer of ${from}, "${m.state}", and does not need it any more.`); return; }
    if (lead.stage === 'pre') { // it asked for a confirmation and heard of an end instead
      lead.answers[from] = { state: m.state, back: m.back };
      this.part(`${from} answers "${m.state}".`);
      this.conclude(id);
      return;
    }
    lead.answers[from] = { state: m.state, back: m.back };
    this.part(`${id} hears from ${from}: "${m.state}".`);
    if (lead.asked.every(o => lead.answers[o])) this.conclude(id);
  }

  /** The participant that asked has all the answers it will get. */
  conclude(id) {
    const p = this.parts[id], { lead } = p;
    const known = { ...lead.answers, [id]: { state: p.state, back: p.back } }, ids = Object.keys(known).sort();
    const silent = IDS.filter(o => !known[o]);
    const having = (...states) => ids.filter(o => states.includes(known[o].state));
    if (silent.length && (this.three || !lead.asked.length)) this.part(`${id} gets no answer from ${list(silent)}.`);
    const done = having('committed').length ? 'committed' : having('aborted').length ? 'aborted' : null;
    if (done) {
      this.part(`${does(having(done), 'has', 'have')} ${done}, so ${id} does the same.`);
      this.settle(id, done);
      return;
    }
    if (!this.three) {
      this.part(`${ids.length > 1 ? `Everybody who answered was only prepared, so nobody could tell ${id} the decision.` : `${id} cannot know the decision.`} It waits, with locks held.`, 'bad');
      this.waitFor(id, known);
      return;
    }
    // Only a participant that was never down can be sure that it missed nothing. Without one, all three must be there.
    const sure = ids.filter(o => !known[o].back), count = sure.length ? sure : ids;
    if (!sure.length && silent.length) {
      this.part(`${ids.length > 1 ? `Everybody who answered has been down, and so has ${id}` : `${id} has been down`}. ${list(silent)} may have decided in that time. ${id} waits, with locks held.`, 'bad');
      this.waitFor(id, known);
      return;
    }
    if (silent.length) this.part(`${id} takes ${silent.length > 1 ? 'them' : 'it'} for crashed.`);
    const pre = count.filter(o => known[o].state === 'precommitted');
    if (!pre.length) {
      this.part(`${count.length < ids.length ? `${does(count, 'was', 'were')} the only ${count.length > 1 ? 'ones' : 'one'} never down, and` : be(ids)} only prepared. The rule of 3PC then says abort.`);
      this.settle(id, 'aborted');
      return;
    }
    this.part(`${be(pre)} precommitted, so all have voted yes. The rule of 3PC then says commit.`);
    if (p.state === 'prepared') {
      this.write(id, 'precommitted');
      this.part(`${id} forces "precommitted" to its disk.`);
    }
    lead.stage = 'pre';
    lead.wait = ids.filter(o => o !== id && known[o].state === 'prepared');
    if (!lead.wait.length) { this.settle(id, 'committed'); return; }
    this.part(`First ${list(lead.wait)} must be precommitted too: ${id} sends PRE-COMMIT.`);
    for (const o of lead.wait) this.send(id, o, 'pre');
  }

  waitFor(id, known) {
    this.waited[this.area(id)] = this.sign(known);
    this.parts[id].lead = null;
  }

  /** The participant that took over ends its own part and tells the others that it heard from. */
  settle(id, done) {
    const { answers } = this.parts[id].lead, tell = Object.keys(answers).filter(o => !FINAL.includes(answers[o].state)).sort();
    this.write(id, done);
    this.part(done === 'committed' ? `${id} forces "committed" to its disk and releases its locks.` : `${id} writes "aborted" to its disk and releases its locks.`, done === 'committed' ? 'ok' : '');
    if (tell.length) this.part(`It tells ${list(tell)}.`);
    for (const o of tell) this.send(id, o, done === 'committed' ? 'commit' : 'abort');
  }

  confirmed(id, from) {
    const { lead } = this.parts[id];
    if (!lead) { this.part(`${from} confirms to ${id}, which does not need it any more.`); return; }
    lead.wait = lead.wait.filter(o => o !== from);
    if (lead.answers[from]) lead.answers[from].state = 'precommitted';
    this.part(`${from} confirms PRE-COMMIT to ${id}.`);
    if (!lead.wait.length) this.settle(id, 'committed');
  }

  /** Nothing is on its way, but somebody who took over still waits for answers. */
  goOn(id) {
    const { lead } = this.parts[id];
    if (lead.stage === 'ask') { this.part(`${id} has waited long enough.`); this.conclude(id); return; }
    const again = lead.wait.filter(o => this.reach(id, o));
    if (again.length) {
      this.part(`${id} has no confirmation from ${list(again)}, and sends PRE-COMMIT again.`);
      for (const o of again) this.send(id, o, 'pre');
      return;
    }
    this.part(`${id} gets no confirmation from ${list(lead.wait)}, takes ${lead.wait.length > 1 ? 'them' : 'it'} for crashed, and goes on.`);
    for (const o of lead.wait) delete lead.answers[o];
    this.settle(id, 'committed');
  }

  // ---- the coordinator ----
  start() {
    if (!this.canStart) return false;
    this.fresh();
    this.number++;
    this.event(() => {
      for (const id of IDS) this.parts[id].state = 'working';
      this.co.phase = 'voting';
      this.part(`Transfer ${this.number}: ${AMOUNT} euros from Alice to Bob. A, B and C have made their changes and hold locks on the rows. The coordinator sends "prepare" to all three.`);
      for (const id of IDS) this.send('co', id, 'prepare');
    });
    return true;
  }

  hear(from, what, m) {
    const { co } = this;
    if (what === 'yes' || what === 'no') {
      if (co.phase !== 'voting') { this.part(`The vote of ${from}, "${what}", is too late. The coordinator ${co.phase === 'asking' ? 'has crashed since, and forgot the voting' : 'has already decided to abort'}.`); return; }
      co.votes[from] = what;
      if (what === 'no') { this.giveUp(`The coordinator has a no from ${from}. One no is enough.`); return; }
      const count = Object.keys(co.votes).length;
      if (count < 3) { this.part(`The coordinator has the yes of ${from}. ${count} of 3 votes are in.`); return; }
      this.part(`The coordinator has the yes of ${from}, the third one. It knows this only in its memory. Nothing is decided yet.`);
      co.todo = { what: this.three ? 'announce' : 'decide', p: 0 };
    } else if (what === 'ready') {
      if (co.phase !== 'pre' || co.ready[from]) { this.part(`${from} confirms PRE-COMMIT to the coordinator, which does not need it any more.`); return; }
      co.ready[from] = true;
      const count = Object.keys(co.ready).length;
      this.part(`${from} confirms PRE-COMMIT. The coordinator has ${count} of 3 confirmations.`);
      if (count === 3) co.todo = { what: 'decide', p: 0 };
    } else if (what === 'done') {
      if (co.phase === 'end') { this.part(`${from} confirms again. The coordinator has already forgotten the transaction.`); return; }
      co.told[from] = true;
      const left = IDS.filter(id => !co.told[id]);
      if (left.length) { this.part(`${from} confirms to the coordinator, which still waits for ${list(left)}.`); return; }
      this.part(`${from} confirms.`);
      this.close();
    } else if (what === 'outcome?') this.reply(from);
    else this.learn(from, m.state);
  }

  reply(id) {
    const { co } = this, asks = `The coordinator is asked by ${id}.`;
    if (co.phase === 'abort') {
      this.part(`${asks} ${this.three ? 'The answer is "abort".' : 'It has no commit record, so the answer is "abort". This is presumed abort.'}`);
      this.send('co', id, 'abort');
    } else if (co.phase === 'commit' || co.phase === 'end') {
      this.part(`${asks} Its disk says "commit", and that is the answer.`);
      this.send('co', id, 'commit');
    } else if (co.phase === 'pre' && !co.ready[id]) {
      this.part(`${asks} It sends PRE-COMMIT again.`);
      this.send('co', id, 'pre');
    } else this.part(`${asks} ${co.phase === 'asking' ? 'It does not know either' : 'It has not decided yet'}, so it gives no answer.`);
  }

  close() {
    this.co.phase = 'end';
    this.co.log.push('end');
    this.part('The coordinator now has an answer from all three. It writes "end" to its disk and forgets the transaction.', 'ok');
  }

  /** A participant reports its state to the coordinator (3PC only). */
  learn(from, state) {
    const { co } = this;
    if (co.phase === 'commit' && state === 'aborted') { // only after a split
      co.told[from] = true;
      this.part(`${from} reports "aborted", but the coordinator has decided commit. No message can repair that.`, 'bad');
      if (IDS.every(id => co.told[id])) this.close();
      return;
    }
    if (!['asking', 'pre'].includes(co.phase) || !FINAL.includes(state)) { this.part(`${from} reports "${state}" to the coordinator. It changes nothing.`); return; }
    co.todo = null;
    this.part(`${from} reports "${state}". The coordinator takes that as the outcome.`);
    if (state === 'aborted') { co.phase = 'abort'; this.doomed = true; return; }
    co.phase = 'commit';
    co.told = { [from]: true };
    co.log.push('commit');
    this.part('It forces "commit" to its disk.');
  }

  /** 3PC: all have voted yes, and everybody hears that before anybody commits. */
  announce() {
    this.co.phase = 'pre';
    this.part('The coordinator sends PRE-COMMIT to all three: "all have agreed, we are going to commit". Nobody commits yet.');
    for (const id of IDS) this.send('co', id, 'pre');
  }

  decide() {
    const { co } = this;
    co.phase = 'commit';
    co.log.push('commit');
    this.part(this.three ? `The coordinator has ${Object.keys(co.ready).length} of 3 confirmations and waits for no more. It decides commit and forces "commit" to its disk. It has told nobody yet.`
      : 'The coordinator forces "commit" to its disk. This write is the decision. It has told nobody yet.', 'ok');
    co.todo = { what: 'tell', p: 0 };
  }

  tell() {
    this.part('The decision is safe on disk, so the coordinator may tell it. It sends "commit" to all three.');
    for (const id of IDS) this.send('co', id, 'commit');
  }

  giveUp(why) {
    const { co } = this, to = IDS.filter(id => co.votes[id] !== 'no');
    co.phase = 'abort';
    this.doomed = true;
    this.part(`${why} It decides abort and tells ${list(to)}.${this.three ? '' : ' It writes nothing to its disk: no record means abort.'}`, 'bad');
    for (const id of to) this.send('co', id, 'abort');
  }

  // ---- timeouts ----
  /** What somebody does next when nothing is on its way. Null when nobody can do anything. Changes nothing itself. */
  quiet() {
    if (this.messages.length || this.co.todo) return null;
    const { co, parts } = this;
    const lead = IDS.find(id => parts[id].lead);
    if (lead) return () => this.goOn(lead);
    const near = IDS.filter(id => this.reach('co', id));
    if (co.up && co.phase === 'voting') {
      const missing = IDS.filter(id => !co.votes[id]);
      return () => this.giveUp(`The vote of ${list(missing)} does not come in time. Nothing is decided yet, so the coordinator may still stop.`);
    }
    if (co.up && co.phase === 'pre') {
      const missing = near.filter(id => !co.ready[id]);
      if (missing.length) return () => {
        this.part(`The coordinator has no confirmation from ${list(missing)}, and sends PRE-COMMIT again.`);
        for (const id of missing) this.send('co', id, 'pre');
      };
      const silent = IDS.filter(id => !co.ready[id]);
      if (silent.length < 3) return () => {
        this.part(`${does(silent, 'does', 'do')} not confirm. The coordinator takes ${silent.length > 1 ? 'them' : 'it'} for crashed and goes on.`);
        co.todo = { what: 'decide', p: 0 };
      };
    }
    if (co.up && co.phase === 'commit') {
      const missing = near.filter(id => !co.told[id]);
      if (missing.length) return () => {
        this.part(`The coordinator has no confirmation from ${list(missing)}, and sends "commit" again.`);
        for (const id of missing) this.send('co', id, 'commit');
      };
    }
    const ask = near.filter(id => this.open(id) && ['abort', 'end'].includes(co.phase));
    if (ask.length) return () => {
      this.part(`${does(ask, 'is', 'are')} in doubt, and ${ask.length > 1 ? 'ask' : 'asks'} the coordinator for the outcome.`);
      for (const id of ask) this.send(id, 'co', 'outcome?');
    };
    for (const area of this.split ? [0, 1] : [0]) { // one participant asks for all that can reach each other
      const doubt = IDS.filter(id => this.area(id) === area && this.open(id) && !this.leads(id));
      const id = doubt.find(x => !parts[x].back) ?? doubt[0];
      if (id && this.waited[area] !== this.situation(id)) return () => this.takeOver(id);
    }
    const idle = IDS.find(id => parts[id].state === 'working');
    if (idle) return () => {
      this.write(idle, 'aborted');
      this.part(`${idle} has not voted, and hears nothing. It has promised nothing, so it may abort alone. It releases its locks.`);
    };
    const knows = co.up && co.phase === 'asking' && near.find(id => this.final(id));
    if (knows) return () => {
      this.part(`The coordinator asks ${knows}: "what is your state?"`);
      this.send('co', knows, 'state?');
    };
    return null;
  }

  // ---- what the learner can do ----
  toggle(who) {
    this.waited = {}; // the situation is new, so those in doubt ask again
    this.event(() => (this.up(who) ? this.crash(who) : who === 'co' ? this.restartBoss() : this.restart(who)));
  }

  crash(who) {
    const boss = who === 'co', me = boss ? this.co : this.parts[who], subject = boss ? 'The coordinator' : who;
    const lost = this.messages.filter(m => m.from === who).length, was = boss ? me.phase : me.state;
    this.messages = this.messages.filter(m => m.from !== who);
    me.up = false;
    if (boss) Object.assign(me, { phase: 'idle', votes: {}, ready: {}, told: {}, todo: null });
    else Object.assign(me, { state: null, lead: null });
    this.part(`${subject} crashes and forgets what was in its memory.${!this.started ? '' : me.log.length ? ` Its disk says "${me.log.at(-1)}".` : boss ? ' No decision is on its disk.' : ' Its disk has no record of this transfer.'}`, 'bad');
    if (lost) this.part(`${lost > 1 ? `Its ${lost} messages` : 'Its message'} on the way ${lost > 1 ? 'are' : 'is'} lost.`);
    if (boss && was !== 'idle' && IDS.some(id => this.locked(id))) this.part(`${does(IDS.filter(id => this.locked(id)), 'still holds its', 'still hold their')} locks.`);
  }

  restart(id) {
    const p = this.parts[id], record = p.log.at(-1);
    p.up = true;
    if (!this.started) { p.state = 'idle'; this.part(`${id} starts again. No transaction is open.`); return; }
    p.back = true;
    p.state = record ?? 'working';
    if (!record) {
      this.write(id, 'aborted');
      this.part(`${id} starts again and finds nothing on its disk. It has promised nothing, so it aborts.`);
    } else if (FINAL.includes(record)) this.part(`${id} starts again and finds "${record}" on its disk. It has nothing to do.`);
    else {
      this.part(`${id} starts again and finds "${record}" on its disk. It takes its locks again, and may not decide alone.`);
      if (!this.leads(id)) return;
      this.part('It asks the coordinator.');
      this.send(id, 'co', 'outcome?');
    }
  }

  restartBoss() {
    const { co } = this, hello = 'The coordinator starts again';
    co.up = true;
    if (!this.started) this.part(`${hello}. No transaction is open.`);
    else if (co.log.includes('end')) { co.phase = 'end'; this.part(`${hello} and finds "end" on its disk. It has nothing to do.`); }
    else if (co.log.includes('commit')) {
      co.phase = 'commit';
      this.part(`${hello} and finds "commit" on its disk, and no "end". It sends "commit" to all three again.`, 'ok');
      for (const id of IDS) this.send('co', id, 'commit');
    } else if (this.three) {
      co.phase = 'asking';
      this.part(`${hello} and finds no decision on its disk. In 3PC the participants may have finished without it, so it does not decide alone.`);
    } else {
      co.phase = 'abort';
      this.doomed = true;
      this.part(`${hello} and finds no decision on its disk. So it has told nobody to commit, and decides abort.`);
    }
  }

  cut() {
    this.waited = {};
    this.split = !this.split;
    this.event(() => {
      if (!this.split) { this.part('The network is whole again. Everybody can reach everybody who is up.'); return; }
      const hit = this.messages.filter(m => !m.lost && !this.linked(m.from, m.to));
      for (const m of hit) m.lost = true;
      this.part(`The network splits. A and the coordinator are on one side, B and C on the other.${hit.length ? ` ${hit.length > 1 ? `${hit.length} messages` : 'One message'} on the way will not get across.` : ''}`, 'bad');
    });
  }

  // ---- the result, seen from outside: it reads every disk, which no party can do ----
  outcome() {
    if (!this.started) return { kind: 'none', title: 'No transfer yet', text: 'Nothing is open, and no locks are held.' };
    const { log } = this.co, record = log.includes('commit');
    const yes = IDS.filter(id => this.final(id) === 'committed'), no = IDS.filter(id => this.final(id) === 'aborted'), doubt = IDS.filter(id => this.open(id));
    const rest = IDS.filter(id => !this.final(id));
    if ((yes.length || record) && no.length) {
      const told = yes.length ? `${list(yes)} committed` : 'The coordinator\'s disk says commit';
      return { kind: 'inconsistent', title: 'Inconsistent', text: `${told}, ${list(no)} aborted. No restart can repair this.${rest.length ? ` ${does(rest, 'has', 'have')} not finished yet.` : ''}` };
    }
    if (yes.length === 3) return { kind: 'commit', title: 'Commit, everywhere', text: 'All three have committed. No locks are held.' };
    if (no.length === 3) return { kind: 'abort', title: 'Abort, everywhere', text: 'All three have aborted. Nothing has changed, and no locks are held.' };
    if (doubt.length && !this.busy) {
      const many = doubt.length > 1, they = many ? 'they' : 'it';
      const why = this.three ? `Everybody ${they} can reach has been down, so others may have decided.`
        : record ? `The coordinator's disk says commit, but ${they} cannot read it.` : `The coordinator's disk has no decision, but ${they} cannot know that.`;
      return { kind: 'blocked', title: `Blocked: ${be(doubt)} in doubt`, text: `${many ? 'They hold their' : 'It holds its'} locks and must wait. ${why}` };
    }
    const missing = `${does(rest, 'has', 'have')} not finished yet.`;
    if (yes.length || record) return { kind: 'commit', title: 'Decided: commit', text: `${record ? 'The commit record is on the coordinator\'s disk.' : `${does(yes, 'has', 'have')} committed.`} ${missing}` };
    if (no.length || this.doomed) return { kind: 'abort', title: 'Decided: abort', text: `${no.length ? `${does(no, 'has', 'have')} aborted.` : 'The coordinator gave up.'} ${missing}` };
    return { kind: 'undecided', title: 'Undecided', text: 'No commit record exists, and nobody has aborted.' };
  }

  /** What the learner can press when nothing moves by itself. */
  hint() {
    const off = [...(this.co.up ? [] : ['the coordinator']), ...IDS.filter(id => !this.parts[id].up)];
    const todo = [off.length && `restart ${list(off)}`, this.split && 'heal the network'].filter(Boolean).join(', and ');
    return `Nothing moves by itself now. To go on, ${todo}.`;
  }

  get values() {
    const did = id => this.final(id) === 'committed';
    return { A: `Alice: ${did('A') ? 100 - AMOUNT : 100} euros`, B: `Bob: ${did('B') ? AMOUNT : 0} euros`, C: `History: ${did('C') ? '1 entry' : 'empty'}` };
  }
}

const ending = log => (FINAL.includes(log.at(-1)) ? log.at(-1) : null);
const WORDS = { pre: 'PRE-COMMIT', ready: '"confirmed"', commit: 'COMMIT', abort: 'ABORT' };
const label = m => (m.what === 'state' ? `"${m.state}"` : WORDS[m.what] ?? `"${m.what}"`);

const PROTOCOLS = [['2pc', 'Two-phase'], ['3pc', 'Three-phase']];
const VOTES = [[null, 'All yes'], ['B', 'B votes no']];
const PHASES = { idle: 'ready', voting: 'collecting votes', pre: 'pre-commit', commit: 'commit', abort: 'abort', end: 'finished', asking: 'no decision' };
// Below 34rem app.css puts the cards of a column side by side. These follow it: full width there, and a gap that messages can cross.
const COLUMN = 'flex: 0 1 clamp(12rem, (34rem - 100cqw) * 999, 100%); min-width: 0; gap: clamp(1rem, (100cqw - 34rem) * 999, 3.25rem)';

class TwoPhaseCommitViz extends Viz {
  heading = 'One transfer, three databases, and a crash at any moment';
  intro = 'Press Step to follow one event at a time. Between two steps, crash or restart anybody, or split the network.';
  settings = { protocol: '2pc', no: null };

  controls() {
    this.net = h('button', { type: 'button', class: 'viz-btn', style: 'flex: 0 0 auto; padding: 0 .85rem', onclick: () => this.act(() => this.sim.cut()) });
    return [
      this.choice('Commit', PROTOCOLS, '2pc', v => { this.settings.protocol = v; this.reset(); }),
      this.choice('Votes', VOTES, null, v => { this.settings.no = v; this.reset(); }),
      this.net,
    ];
  }

  nodes() {
    const button = run => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) });
    const card = (title, ...buttons) => {
      const value = h('span', { class: 'viz-label', style: 'margin: 0' }), state = h('strong', { style: 'font-size: min(1.125rem, 4.2vw)' }), locks = h('span', { class: 'viz-label', style: 'margin: 0' });
      const disk = h('div', { style: 'font: .8125rem/1.5 var(--mono); color: var(--strong)' });
      const box = h('div', { class: 'viz-node', style: 'min-width: 0' }, h('p', { class: 'viz-name' }, title), value,
        h('span', { class: 'viz-label' }, 'In memory'), state, locks,
        h('div', { style: 'margin-top: .5rem; padding: .3rem .5rem; border: 1px solid var(--line); border-radius: 5px; background: var(--bg)' }, h('span', { class: 'viz-label' }, 'On disk'), disk),
        h('div', { class: 'viz-buttons', style: 'flex-wrap: wrap' }, buttons));
      return { box, value, state, locks, disk, buttons };
    };
    this.el = {
      co: card('Coordinator', button(() => this.sim.start()), button(() => this.sim.toggle('co'))),
      ...Object.fromEntries(IDS.map(id => [id, card(`Database ${id}`, button(() => this.sim.toggle(id)))])),
    };
    this.gap = h('p', { style: 'width: 5.25rem; margin: 0 auto; padding: .1rem .4rem; text-align: center; border: 1px dashed var(--bad); border-radius: 5px; background: var(--bg); color: var(--bad); font-size: .875rem' }, 'Network split');
    const column = (...ids) => h('div', { class: 'viz-column', style: COLUMN }, ids.map(id => this.el[id].box));
    this.result = h('strong', {});
    this.reason = h('span', { class: 'viz-label', style: 'margin: 0; min-height: 2.7em' });
    this.verdict = h('div', { class: 'viz-node', style: 'grid-column: 1 / -1; margin-bottom: 1.25rem' }, this.result, this.reason);
    return [this.verdict, h('div', { style: 'grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem' }, column('co', 'A'), this.gap, column('B', 'C'))];
  }

  init() {
    this.sim = new TwoPhaseCommit(this.settings, (text, kind) => this.log(text, kind));
    this.rested = false;
  }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }

  next() {
    const { sim } = this;
    if (!sim.canStart) { this.log(sim.hint()); return false; }
    if (sim.over && !this.rested && this.mode === 'play') { this.rested = true; return false; } // leave the ending on screen
    this.rested = false;
    return sim.start();
  }

  render() {
    const { sim, el } = this, { co } = sim;
    const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const tag = (b, text, aria, off = false) => { put(b, text); b.setAttribute('aria-label', aria); b.setAttribute('aria-disabled', off); };
    const rows = (node, log) => {
      put(node, log.length ? log.join('\n') : 'nothing');
      node.style.whiteSpace = 'pre-line';
      node.style.minHeight = sim.three ? '4.5em' : '3em';
    };
    const out = sim.outcome();
    put(this.result, out.title);
    put(this.reason, out.text);
    this.result.style.color = out.kind === 'commit' ? 'var(--ok)' : '';
    this.verdict.dataset.state = ['blocked', 'inconsistent'].includes(out.kind) ? 'bad' : out.kind === 'undecided' ? 'here' : '';
    tag(this.net, sim.split ? 'Heal the network' : 'Split the network', sim.split ? 'Heal the network' : 'Split the network: A and the coordinator on one side, B and C on the other');
    this.gap.style.visibility = sim.split ? 'visible' : 'hidden';

    const votes = Object.keys(co.votes).length;
    put(el.co.value, 'Asks and decides');
    put(el.co.state, co.up ? PHASES[co.phase] : 'off');
    put(el.co.locks, !co.up ? 'Memory lost' : co.phase === 'voting' ? `${votes} of 3 votes` : co.phase === 'pre' ? `${Object.keys(co.ready).length} of 3 confirmed` : co.phase === 'commit' ? `${Object.keys(co.told).length} of 3 confirmed` : co.phase === 'asking' ? 'Must ask' : 'Nothing to wait for');
    rows(el.co.disk, co.log);
    el.co.box.dataset.state = !co.up ? 'bad' : ['voting', 'pre', 'commit', 'asking'].includes(co.phase) ? 'here' : '';
    tag(el.co.buttons[0], 'Start', 'Start a transfer', !sim.canStart);
    tag(el.co.buttons[1], co.up ? 'Crash' : 'Restart', `${co.up ? 'Crash' : 'Restart'} the coordinator`);
    for (const id of IDS) {
      const p = sim.parts[id], c = el[id];
      put(c.value, sim.values[id]);
      put(c.state, !p.up ? 'off' : p.state === 'idle' ? 'ready' : p.state);
      c.state.style.color = p.state === 'committed' && out.kind !== 'inconsistent' ? 'var(--ok)' : '';
      put(c.locks, !p.up ? 'Memory lost' : sim.open(id) ? 'Locks held, in doubt' : sim.locked(id) ? 'Locks held' : 'No locks');
      rows(c.disk, p.log);
      c.box.dataset.state = !p.up || (out.kind === 'inconsistent' && sim.final(id)) ? 'bad' : sim.locked(id) ? 'here' : '';
      tag(c.buttons[0], p.up ? 'Crash' : 'Restart', `${p.up ? 'Crash' : 'Restart'} database ${id}`);
    }

    const pairs = [['co', 'A'], ['co', 'B'], ['co', 'C']];
    for (const [a, b] of [['A', 'B'], ['A', 'C'], ['B', 'C']]) if (sim.messages.some(m => [m.from, m.to].sort().join() === `${a},${b}`)) pairs.push([a, b]);
    this.draw(pairs.map(([a, b]) => ({ a: el[a].box, b: el[b].box, off: !sim.reach(a, b) })), sim.messages.map(m => {
      const t = Math.min(m.p, 1);
      // A message that cannot cross the split stops halfway.
      return { a: el[m.from].box, b: el[m.to].box, t: m.lost ? t / 2 : t, text: label(m).replaceAll('"', ''), kind: m.lost || m.what === 'no' ? 'bad' : ['yes', 'ready', 'done', 'state'].includes(m.what) ? 'answer' : 'ask' };
    }));
  }
}
define('two-phase-commit', TwoPhaseCommitViz);
