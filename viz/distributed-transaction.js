// One order that changes three databases, run as two-phase commit or as a saga. Shows locks, in-doubt participants,
// compensation, and what another purchase sees in the middle.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const PRICE = 30, MONEY = 100, OTHER = 90;
// Seconds on screen, not to scale. They differ so that answers arrive one after another.
const TRIP = { orders: 1, payment: 1.25, stock: 1.5 }, SILENCE = 1.6;
const NAMES = { orders: 'Orders', payment: 'Payment', stock: 'Stock' };
const IDS = Object.keys(NAMES);
// The saga in order. undo is the compensation of a step that succeeded.
const STEPS = [
  { at: 'orders', name: 'create', undo: 'cancel' }, { at: 'payment', name: 'charge', undo: 'refund' },
  { at: 'stock', name: 'reserve' }, { at: 'orders', name: 'confirm' },
];
const list = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** The simulation, with no drawing. method: '2pc' or 'saga'. say(text, kind) receives the story. */
export class DistributedTransaction {
  constructor({ method = '2pc', soldOut = false } = {}, say = () => {}) {
    Object.assign(this, { method, soldOut, say, number: 0, up: true, messages: [], tx: null });
    this.fresh();
  }

  get boss() { return this.method === '2pc' ? 'The coordinator' : 'The orchestrator'; }

  fresh() {
    const old = this.parts;
    this.parts = Object.fromEntries(IDS.map(id => [id, { id, name: NAMES[id], up: old?.[id].up ?? true, prepared: false, results: {} }]));
    this.order = 'none'; // none, pending, confirmed, cancelled
    this.balance = MONEY;
    this.items = this.soldOut ? 0 : 1;
    this.other = 'none'; // none, waiting, paid, refused, failed
  }

  get active() { return !!this.tx && !this.tx.over; }
  /** Silence: something was asked, and no answer is on its way. */
  get silent() { return this.active && this.up && !this.tx.stalled && !this.messages.length; }
  get busy() { return this.messages.length > 0 || this.silent; }

  place() {
    if (this.active || this.busy) return false;
    if (!this.up) { this.say(`${this.boss} is off, so nobody can start an order. Turn it on.`, 'bad'); return false; }
    this.fresh();
    this.number++;
    this.tx = { phase: 'prepare', votes: {}, acked: {}, step: 0, back: false, stalled: false, over: false, wait: 0 };
    const start = `Order ${this.number}: a customer with ${MONEY} euros buys an item for ${PRICE}.`;
    if (this.method === '2pc') {
      this.say(`${start} The coordinator asks all three services to prepare.`);
      for (const id of IDS) this.send(id, 'prepare');
    } else {
      this.say(`${start} The orchestrator saves "step 1" to its disk and asks Orders to create the order.`);
      this.send('orders', 'create');
    }
    return true;
  }

  send(id, what) { this.messages.push({ part: id, what, reply: null, p: 0 }); }

  tick(dt) {
    if (this.silent) {
      if ((this.tx.wait += dt) < SILENCE) return false;
      this.tx.wait = 0;
      this.timeout();
      return true;
    }
    for (const m of this.messages) m.p += dt / TRIP[m.part];
    const m = this.messages.find(x => x.p >= 1); // one event at a time
    if (!m) return false;
    this.messages.splice(this.messages.indexOf(m), 1);
    if (m.reply === null) this.arrive(m); else this.answer(m);
    return true;
  }

  answerWith(m, reply) { this.messages.push({ ...m, reply, p: 0 }); }

  // ---- a message reaches a service ----
  arrive(m) {
    const part = this.parts[m.part];
    if (!part.up) { this.say(`${part.name} is off. The "${m.what}" message reaches nobody.`, 'bad'); return; }
    if (this.method === 'saga') this.local(part, m);
    else if (m.what === 'prepare') this.prepare(part, m);
    else this.finish(part, m);
  }

  prepare(part, m) {
    const no = part.id === 'payment' && this.balance < PRICE ? `only ${this.balance} euros are left` : part.id === 'stock' && !this.items ? 'the item is sold out' : '';
    if (no) this.say(`${part.name} votes no: ${no}. It keeps no lock.`, 'bad');
    else {
      part.prepared = true;
      this.say(`${part.name} checks its part, saves it to disk as prepared, locks it, and votes yes. From now on it may not change its mind.`);
    }
    this.answerWith(m, no ? 'no' : 'yes');
  }

  finish(part, m) {
    const commit = m.what === 'commit';
    if (!part.prepared) this.say(`${part.name} has nothing prepared for this order any more. It only confirms.`);
    else {
      part.prepared = false;
      if (commit) this.apply(part.id);
      this.say(`${part.name} ${commit ? 'commits its part' : 'drops its prepared part, so nothing changed there'}, and releases its lock.`, commit ? 'ok' : '');
      if (part.id === 'payment') this.unblock();
    }
    this.answerWith(m, 'done');
  }

  apply(id) {
    if (id === 'orders') this.order = 'confirmed';
    if (id === 'payment') this.balance -= PRICE;
    if (id === 'stock') this.items--;
  }

  /** One local transaction of the saga. The result is saved with it, so a repeated request changes nothing. */
  local(part, m) {
    if (part.results[m.what]) {
      this.say(`${part.name} finds this order's "${m.what}" in its table. It changes nothing and repeats its answer.`);
      this.answerWith(m, part.results[m.what]);
      return;
    }
    let reply = 'ok', text, kind = '';
    switch (m.what) {
      case 'create': this.order = 'pending'; text = 'Orders saves the order as pending and commits.'; break;
      case 'charge':
        if (this.balance < PRICE) { reply = 'no'; kind = 'bad'; text = `Payment refuses: only ${this.balance} euros are left.`; }
        else { this.balance -= PRICE; text = `Payment takes ${PRICE} euros and commits. ${this.balance} are left, and everyone can see that already.`; }
        break;
      case 'reserve':
        if (!this.items) { reply = 'no'; kind = 'bad'; text = 'Stock refuses: the item is sold out. But the payment is already committed.'; }
        else { this.items--; text = 'Stock reserves the item and commits.'; }
        break;
      case 'confirm': this.order = 'confirmed'; text = 'Orders marks the order as confirmed and commits.'; break;
      case 'refund': this.balance += PRICE; text = `Payment gives ${PRICE} euros back, in a new transaction. The balance is ${this.balance}.`; break;
      case 'cancel': this.order = 'cancelled'; text = 'Orders marks the order as cancelled. The row stays: it is history, not a rollback.'; break;
    }
    part.results[m.what] = reply;
    this.say(text, kind);
    this.answerWith(m, reply);
  }

  // ---- an answer reaches the coordinator or orchestrator ----
  answer(m) {
    const { tx } = this, part = this.parts[m.part];
    if (!this.up) {
      const stuck = this.method === '2pc' && part.prepared;
      this.say(`${this.boss} is off, so the answer from ${part.name} reaches nobody.${stuck ? ` ${part.name} is prepared and cannot decide alone. Its lock stays.` : ''}`, 'bad');
      return;
    }
    if (this.method === 'saga') this.advance(m);
    else if (m.what === 'prepare') {
      if (tx.phase !== 'prepare') { this.say(`The vote from ${part.name} arrives after the decision. It changes nothing.`); return; }
      tx.votes[m.part] = m.reply;
      const count = Object.keys(tx.votes).length;
      if (count < 3) this.say(`The coordinator has the vote of ${part.name}: ${m.reply}. ${count} of 3 votes are in.`, m.reply === 'no' ? 'bad' : '');
      else {
        const nos = IDS.filter(id => tx.votes[id] === 'no').map(id => NAMES[id]);
        if (nos.length) this.decide('abort', `The last vote is in, and ${list(nos)} voted no.`);
        else this.decide('commit', 'All three voted yes.');
      }
    } else {
      tx.acked[m.part] = true;
      const left = this.unacked();
      if (left.length) this.say(`${part.name} confirms. The coordinator still waits for ${list(left.map(id => NAMES[id]))}.`);
      else this.close();
    }
  }

  unacked() { return IDS.filter(id => !this.tx.acked[id]); }

  decide(what, why) {
    const { tx } = this;
    tx.phase = what;
    for (const id of IDS) if (what === 'abort' && tx.votes[id] === 'no') tx.acked[id] = true; // it holds nothing
    this.say(`${why} The coordinator writes "${what}" to its disk. That line is the decision. Then it tells the services.`, what === 'commit' ? 'ok' : 'bad');
    if (this.unacked().length) for (const id of this.unacked()) this.send(id, what);
    else this.close();
  }

  close() {
    this.tx.over = true;
    const commit = this.tx.phase === 'commit';
    this.say(commit ? 'Every service has confirmed. The order is complete in all three databases.' : 'Every service has let go. The order changed nothing in any database.', commit ? 'ok' : '');
  }

  current() {
    const s = STEPS[this.tx.step];
    return { at: s.at, what: this.tx.back ? s.undo : s.name };
  }

  advance(m) {
    const { tx } = this, now = this.current();
    if (tx.over || now.what !== m.what) { this.say(`The orchestrator gets the answer to "${m.what}" a second time and ignores it.`); return; }
    if (!tx.back && m.reply === 'ok') {
      if (++tx.step === STEPS.length) { tx.step--; tx.over = true; this.say('The orchestrator saves "finished". All steps have succeeded.', 'ok'); return; }
    } else {
      tx.back = true;
      tx.step--; // the refused step changed nothing, so the one before it is the first to undo
      if (tx.step < 0) { tx.step = 0; tx.over = true; this.say('The orchestrator saves "cancelled". Every completed step has been compensated.'); return; }
    }
    const next = this.current();
    this.say(`The orchestrator saves its progress, then asks ${NAMES[next.at]} to ${next.what}.${tx.back && m.reply === 'no' ? ' It now works backwards: each finished step needs a compensation.' : ''}`);
    this.send(next.at, next.what);
  }

  // ---- silence, crashes and restarts ----
  timeout() {
    const { tx } = this;
    if (this.method === '2pc' && tx.phase === 'prepare') {
      const quiet = IDS.filter(id => !tx.votes[id]).map(id => NAMES[id]);
      this.decide('abort', `No vote from ${list(quiet)} in time. Nothing is decided yet, so it is still safe to stop.`);
      return;
    }
    const targets = this.method === '2pc' ? this.unacked().map(id => ({ at: id, what: tx.phase })) : [this.current()];
    const ready = targets.filter(t => this.parts[t.at].up);
    if (ready.length) {
      this.say(`No answer from ${list(ready.map(t => NAMES[t.at]))}. ${this.boss} sends the message again.`);
      for (const t of ready) this.send(t.at, t.what);
      return;
    }
    tx.stalled = true;
    const names = list(targets.map(t => NAMES[t.at]));
    this.say(this.method === '2pc'
      ? `No answer from ${names}. The decision is "${tx.phase}" and cannot change, so the coordinator keeps trying until ${names} can hear it.`
      : `No answer from ${names}. The orchestrator keeps trying. The steps already committed stay visible while it waits.`, 'bad');
  }

  toggle(id) {
    const part = this.parts[id];
    part.up = !part.up;
    if (!part.up) {
      let more = part.prepared ? ' Its prepared part is on disk, and will be locked again when it returns.' : ' What it committed is safe on disk.';
      if (id === 'payment' && this.other === 'waiting') { this.other = 'failed'; more += ' The other purchase loses its connection and fails.'; }
      this.say(`${part.name} loses power.${more}`, 'bad');
      return;
    }
    this.say(`${part.name} starts again.${part.prepared ? ' It finds its prepared part on disk, locks it, and still needs the decision.' : ''}`);
    if (!this.active || !this.up || !this.tx.stalled) return;
    const what = this.method === '2pc' ? !this.tx.acked[id] && this.tx.phase : this.current().at === id && this.current().what;
    if (!what) return;
    this.tx.stalled = false;
    this.say(`${part.name} is back, and ${this.boss.toLowerCase()} sends "${what}" again.`);
    this.send(id, what);
  }

  toggleBoss() {
    this.up = !this.up;
    const { tx } = this;
    if (!this.up) {
      if (tx) { tx.stalled = false; tx.wait = 0; }
      const held = IDS.filter(id => this.parts[id].prepared).map(id => NAMES[id]);
      const more = !this.active ? '' : this.method === 'saga' ? ' The order stops where it is. No lock is held, but the work is half done.'
        : held.length ? ` ${list(held)} ${held.length > 1 ? 'are' : 'is'} prepared, and must wait with locks held.` : '';
      this.say(`${this.boss} loses power.${more}`, 'bad');
      return;
    }
    if (!this.active) { this.say(`${this.boss} starts again. No order is unfinished.`); return; }
    if (this.method === 'saga') {
      const { at, what } = this.current();
      this.say(`The orchestrator starts again and reads its saved progress. It cannot know whether "${what}" was done, so it asks ${NAMES[at]} again.`);
      this.send(at, what);
    } else if (tx.phase === 'prepare') this.decide('abort', 'The coordinator starts again and finds no decision on its disk, so it may not guess "commit".');
    else {
      this.say(`The coordinator starts again and finds "${tx.phase}" on its disk. It tells every service that has not confirmed.`);
      for (const id of this.unacked()) this.send(id, tx.phase);
    }
  }

  // ---- another purchase by the same customer ----
  get canSpend() { return this.other === 'none' || this.other === 'failed'; }

  spend() {
    if (!this.canSpend) return false;
    const { payment } = this.parts;
    if (!payment.up) { this.other = 'failed'; this.say('Payment is off, so the other purchase fails.', 'bad'); }
    else if (payment.prepared) { this.other = 'waiting'; this.say(`The same customer spends ${OTHER} euros in another shop. The account is locked, so that purchase waits.`, 'bad'); }
    else this.buy('The same customer');
    return true;
  }

  buy(who) {
    if (this.balance >= OTHER) { this.balance -= OTHER; this.other = 'paid'; this.say(`${who} spends ${OTHER} euros in another shop. Payment accepts, and ${this.balance} are left.`, 'ok'); return; }
    this.other = 'refused';
    const open = this.method === 'saga' && this.active && this.parts.payment.results.charge === 'ok' && !this.parts.payment.results.refund;
    this.say(`${who} tries to spend ${OTHER} euros in another shop. Payment refuses: ${this.balance} are left.${open ? ' It counted the money of an order that is not finished and may still be cancelled.' : ''}`, 'bad');
  }

  unblock() { if (this.other === 'waiting') this.buy('The lock is gone, and the waiting customer'); }
}

const METHODS = [['2pc', 'Two-phase commit'], ['saga', 'Saga']];
const SHELF = [[false, 'In stock'], [true, 'Sold out']];
const OTHERS = { none: 'Not yet', waiting: 'Waiting', paid: 'Paid', refused: 'Refused', failed: 'Failed' };
const ORDERS = { none: 'No order', pending: 'Pending', confirmed: 'Confirmed', cancelled: 'Cancelled' };

class DistributedTransactionViz extends Viz {
  heading = 'One order, three databases';
  intro = 'Press Place order. Or press Step to follow it one event at a time, and turn something off on the way.';
  settings = { method: '2pc', soldOut: false };

  controls() {
    return [
      this.choice('Method', METHODS, '2pc', v => { this.settings.method = v; this.reset(); }),
      this.choice('Item', SHELF, false, v => { this.settings.soldOut = v; this.reset(); }),
    ];
  }

  nodes() {
    const button = run => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) });
    const card = (name, ...buttons) => {
      const title = h('p', { class: 'viz-name' }, name), note = h('span', { class: 'viz-label' }), value = h('strong', { style: 'font-size: min(1.25rem, 4vw)' }); // "Confirmed" must fit a phone
      return { title, note, value, buttons, box: h('div', { class: 'viz-node' }, title, note, value, h('div', { class: 'viz-buttons', style: 'flex-wrap: wrap' }, buttons)) };
    };
    this.el = {
      boss: card('', button(() => this.sim.place()), button(() => this.sim.toggleBoss())),
      ...Object.fromEntries(IDS.map(id => [id, card(NAMES[id], button(() => this.sim.toggle(id)))])),
      other: card('Other shop', button(() => this.sim.spend())),
    };
    const column = (...cards) => h('div', { class: 'viz-column' }, cards.map(c => c.box));
    return [column(this.el.boss), column(...IDS.map(id => this.el[id])), column(this.el.other)];
  }

  init() { this.sim = new DistributedTransaction(this.settings, (text, kind) => this.log(text, kind)); }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }

  next() {
    const { sim } = this;
    if (!sim.active) return sim.place();
    const off = sim.up ? IDS.filter(id => !sim.parts[id].up).map(id => NAMES[id]) : [sim.boss.toLowerCase()];
    this.log(`Nothing can move now. Turn on ${list(off)}.`, 'bad');
    return false;
  }

  render() {
    const { sim, el } = this, { tx } = sim;
    const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const set = (c, note, value, state) => { put(c.note, note); put(c.value, value); c.box.dataset.state = state; };
    const label = (b, text, aria, off = false) => { put(b, text); b.setAttribute('aria-label', aria); b.setAttribute('aria-disabled', off); };
    const power = (b, up, name) => label(b, up ? 'Turn off' : 'Turn on', `${up ? 'Turn off' : 'Turn on'} ${name}`);

    const boss = sim.method === '2pc' ? 'Coordinator' : 'Orchestrator';
    put(el.boss.title, boss);
    const phase = !tx ? 'Nothing' : sim.method === '2pc' ? { prepare: 'No decision', commit: 'Commit', abort: 'Abort' }[tx.phase]
      : tx.over ? (tx.back ? 'Cancelled' : 'Finished') : sim.current().what.replace(/^./, c => c.toUpperCase());
    set(el.boss, sim.up ? 'On its disk' : 'Off, on its disk', phase, !sim.up ? 'bad' : sim.active ? 'here' : '');
    label(el.boss.buttons[0], 'Place order', 'Place an order', sim.active || sim.busy || !sim.up);
    power(el.boss.buttons[1], sim.up, boss);

    const values = { orders: ORDERS[sim.order], payment: `${sim.balance} euros`, stock: `${sim.items} left` };
    for (const id of IDS) {
      const p = sim.parts[id];
      set(el[id], `${p.up ? '' : 'Off. '}${p.prepared ? 'Locked' : p.up ? 'Committed' : ''}`.trim(), values[id], !p.up ? 'bad' : p.prepared ? 'here' : '');
      power(el[id].buttons[0], p.up, NAMES[id]);
    }
    set(el.other, 'Same customer', OTHERS[sim.other], sim.other === 'waiting' ? 'here' : ['refused', 'failed'].includes(sim.other) ? 'bad' : '');
    label(el.other.buttons[0], `Spend ${OTHER}`, `Spend ${OTHER} euros in the other shop`, !sim.canSpend);

    this.draw([
      ...IDS.map(id => ({ a: el.boss.box, b: el[id].box, off: !sim.up || !sim.parts[id].up })),
      { a: el.other.box, b: el.payment.box, off: !sim.parts.payment.up },
    ], sim.messages.map(m => {
      const a = el.boss.box, b = el[m.part].box, text = (m.reply ?? m.what).replace(/^./, c => c.toUpperCase());
      return m.reply === null ? { a, b, t: Math.min(m.p, 1), text, kind: 'ask' } : { a: b, b: a, t: Math.min(m.p, 1), text, kind: m.reply === 'no' ? 'bad' : 'answer' };
    }));
  }
}
define('distributed-transaction', DistributedTransactionViz);
