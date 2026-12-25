// A producer, a RabbitMQ-like classic queue and up to four consumers: backlog, acknowledgements,
// redelivery, prefetch and fanout. The network takes no time here, so a consumer finishes exactly
// one message per work time. The moving labels are only there to show what went where.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const MOST = 4, FULL = 30, SLOW = 4;
const FLY = 0.45; // seconds a moving label stays on screen
const EPS = 1e-9;

const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const and = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
const num = n => String(Math.round(n * 100) / 100);
const names = list => {
  const ids = list.map(m => m.id);
  const run = ids.length > 3 && ids.every((id, i) => !i || id === ids[i - 1] + 1);
  return run ? `${ids[0]} to ${ids.at(-1)}` : and(ids);
};
const msgs = list => `message${list.length === 1 ? '' : 's'} ${names(list)}`;

/**
 * The simulation, with no drawing. prefetch: 0 means no limit. ack: 'manual' (after the work) or
 * 'auto' (the broker deletes a message as soon as it sends it). say(text, kind) receives the story.
 */
export class MessageQueue {
  constructor({ rate = 2, work = 1, consumers = 2, prefetch = 1, ack = 'manual', fanout = false, slow = [] } = {}, say = () => {}) {
    Object.assign(this, { rate, work, prefetch, ack, fanout, say });
    this.queues = (fanout ? ['Email queue', 'Stats queue'] : ['Queue']).map(name => (
      { name, ready: [], acked: 0, lost: 0, twice: 0, published: 0, turn: -1, done: new Set() }));
    this.consumers = [];
    this.sent = 0;
    this.stream = false;
    this.until = 0; // seconds to the next message of the stream
    this.flights = [];
    for (let i = 0; i < consumers; i++) this.consumers.push(this.create(i, slow.includes(i)));
  }

  create(i, slow = false) {
    return { i, name: `C${i + 1}`, queue: this.fanout ? i % 2 : 0, up: true, slow, armed: false, held: [], job: null, done: 0 };
  }

  get busy() { return this.stream || this.flights.length > 0 || this.consumers.some(c => c.job); }
  on(q) { return this.consumers.filter(c => this.queues[c.queue] === q); }
  unacked(q) { return this.ack === 'auto' ? 0 : this.on(q).reduce((n, c) => n + c.held.length, 0); }
  /** Messages of a queue whose work is not finished: in the queue, or held by a consumer. */
  backlog(q) { return q.ready.length + this.on(q).reduce((n, c) => n + c.held.length, 0); }
  get full() { return this.queues.some(q => this.backlog(q) >= FULL); }
  time(c) { return this.work * (c.slow ? SLOW : 1); }

  /** Arrivals against what the consumers of a queue can do at most, in messages a second. */
  rates(q) {
    const into = this.stream ? this.rate : 0;
    const out = this.on(q).filter(c => c.up).reduce((n, c) => n + 1 / this.time(c), 0);
    const trend = !into ? 'none' : into > out + EPS ? 'grows' : into < out - EPS ? 'shrinks' : 'level';
    return { into, out, trend };
  }

  /** A moving label. after: seconds before it sets off, so two on one wire do not overlap. */
  fly(from, to, text, kind, after = 0) { this.flights.push({ from, to, text: String(text), kind, age: -after }); }

  // ---- the broker ----
  /** Sends ready messages to consumers that may take one, each in turn. Returns sentences about it. */
  dispatch() {
    const said = [];
    this.queues.forEach((q, n) => {
      const got = new Map();
      while (q.ready.length) {
        const can = this.on(q).filter(c => c.up && (this.ack === 'auto' || !this.prefetch || c.held.length < this.prefetch));
        if (!can.length) break;
        const c = can.find(x => x.i > q.turn) ?? can[0];
        q.turn = c.i;
        const m = q.ready.shift();
        c.held.push(m);
        if (this.ack === 'auto') q.acked++;
        if (!got.has(c)) got.set(c, []);
        got.get(c).push(m);
        this.begin(c);
      }
      if (!got.size) return;
      // An ack or a return that has just set off uses the same wire, so the delivery waits for it.
      const after = this.flights.some(f => f.to === `q${n}` && f.from[0] === 'c' && !f.age) ? FLY : 0;
      for (const [c, list] of got) this.fly(`q${n}`, `c${c.i}`, list.length > 1 ? `${list[0].id} +${list.length - 1}` : list[0].id, 'ask', after);
      const all = [...got.values()].flat(), again = all.filter(m => m.redelivered);
      const parts = [...got].map(([c, list]) => `${msgs(list)} to ${c.name}`);
      const one = all.length === 1;
      said.push(`The broker ${this.ack === 'auto' ? 'sends' : 'delivers'} ${and(parts)}${this.fanout ? ` from the ${q.name}` : ''}.`
        + (again.length ? ` ${again.length === all.length ? (one ? 'It is' : 'They are') : `${msgs(again).replace('m', 'M')} ${again.length === 1 ? 'is' : 'are'}`} marked redelivered.` : '')
        + (this.ack === 'auto' ? ` It deletes ${one ? 'it' : 'them'} at once.` : ` ${one ? 'It stays' : 'They stay'} unacked until an ack arrives.`));
    });
    return said;
  }

  begin(c) {
    if (!c.job && c.held.length) c.job = { left: this.time(c) };
  }

  publish(count) {
    const first = this.sent + 1;
    for (let k = 0; k < count; k++) {
      this.sent++;
      for (const q of this.queues) { q.ready.push({ id: this.sent, redelivered: false, returns: 0 }); q.published++; }
    }
    const text = count > 1 ? `${first} to ${this.sent}` : `${first}`;
    this.queues.forEach((q, n) => this.fly('producer', `q${n}`, text, 'ask'));
    this.fly('q0', 'producer', 'confirm', 'answer', FLY);
    const what = count > 1 ? `messages ${text}` : `message ${text}`, it = count > 1 ? 'them' : 'it';
    return this.fanout
      ? `The exchange puts a copy of ${what} in both queues. The broker confirms, and the producer goes on.`
      : `The broker has ${what} and confirms ${it}. The producer goes on without waiting for a consumer.`;
  }

  send(count = 1) {
    const said = [this.publish(count), ...this.dispatch()];
    const idle = this.queues.filter(q => q.ready.length && !this.on(q).some(c => c.up));
    for (const q of idle) said.push(`The ${q.name.replace('Queue', 'queue')} has no running consumer, so its messages wait there.`);
    this.say(said.join(' '), '');
  }

  setStream(on) {
    if (on === this.stream) return;
    if (on && this.full) { this.say(`The stream does not start: ${FULL} or more messages are unfinished. Let consumers work first.`, 'bad'); return; }
    this.stream = on;
    this.until = 0;
    this.say(on ? `The producer starts a stream: ${num(this.rate)} a second.` : 'The producer stops its stream. What is unfinished stays until a consumer finishes it.', '');
  }

  // ---- time ----
  /** Moves on by dt seconds at most, and stops at the first thing that happens. */
  tick(dt) {
    const jobs = this.consumers.filter(c => c.job);
    const next = Math.min(...jobs.map(c => c.job.left), this.stream ? this.until : Infinity);
    const step = Math.max(0, Math.min(dt, next));
    for (const c of jobs) c.job.left -= step;
    if (this.stream) this.until -= step;
    for (const f of this.flights) f.age += dt;
    this.flights = this.flights.filter(f => f.age < FLY);
    // Work that ends at the same moment as an arrival comes first, so a level queue stays level.
    const c = jobs.find(x => x.job.left <= EPS);
    if (c) { this.finish(c); return true; }
    if (this.stream && this.until <= EPS) {
      this.until = 1 / this.rate;
      const said = [this.publish(1), ...this.dispatch()];
      if (this.full) {
        this.stream = false;
        said.push(`${FULL} messages are unfinished, so the simulation stops the stream here to stay small.`);
      }
      this.say(said.join(' '), this.full ? 'bad' : '');
      return true;
    }
    return false;
  }

  /** Runs for a length of time. For tests. */
  run(seconds) {
    for (let left = seconds; left > EPS;) {
      const next = Math.min(left, ...this.consumers.filter(c => c.job).map(c => c.job.left), this.stream ? this.until : Infinity);
      this.tick(next);
      left -= next;
    }
  }

  finish(c) {
    const q = this.queues[c.queue], m = c.held.shift(), auto = this.ack === 'auto';
    c.job = null;
    c.done++;
    const again = q.done.has(m.id);
    if (again) q.twice++;
    q.done.add(m.id);
    const done = again
      ? `${c.name} finishes message ${m.id}. That work was already done once, so it has now happened twice.`
      : `${c.name} finishes message ${m.id}.`;
    if (c.armed) {
      if (!auto) c.held.unshift(m);
      this.crash(c, `${done} Then it crashes${auto ? '.' : ', before it sends the ack.'}`);
      return;
    }
    if (!auto) { q.acked++; this.fly(`c${c.i}`, `q${c.queue}`, `ack ${m.id}`, 'answer'); }
    this.begin(c);
    const said = [done, auto ? 'The broker deleted it when it sent it, so there is nothing to acknowledge.' : 'It sends the ack, and only now does the broker delete the message.'];
    said.push(...this.dispatch());
    said.push(...this.stuck(q));
    this.say(said.join(' '), again ? 'bad' : 'ok');
  }

  /** A sentence when one consumer has nothing to do while messages wait inside another. */
  stuck(q) {
    const list = this.on(q).filter(c => c.up), idle = list.filter(c => !c.job);
    const behind = list.filter(c => c.held.length > 1);
    if (q.ready.length || !idle.length || !behind.length) return [];
    const waits = behind.map(c => `${many(c.held.length - 1, 'message')} inside ${c.name}`);
    return [`${and(idle.map(c => c.name))} ${idle.length === 1 ? 'is' : 'are'} idle, while ${and(waits)} ${behind.length === 1 && behind[0].held.length === 2 ? 'waits' : 'wait'} behind the one being worked on.`];
  }

  // ---- consumers ----
  /** The connection of a consumer closes. Returns what happens to the messages it holds. */
  close(c) {
    const q = this.queues[c.queue], held = c.held;
    c.held = [];
    c.job = null;
    c.armed = false;
    if (!held.length) return [`${c.name} held no unfinished message${this.ack === 'auto' ? '' : ' without an ack'}.`];
    const one = held.length === 1;
    if (this.ack === 'auto') {
      q.lost += held.length;
      this.fly(`c${c.i}`, `q${c.queue}`, `lost ${held.length}`, 'bad');
      return [`${msgs(held).replace('m', 'M')} ${one ? 'is' : 'are'} lost: ${one ? 'it was' : 'they were'} not finished, and the broker had already deleted ${one ? 'it' : 'them'}.`];
    }
    for (const m of held) {
      m.redelivered = true;
      m.returns++;
      const at = q.ready.findIndex(x => x.id > m.id);
      q.ready.splice(at < 0 ? q.ready.length : at, 0, m);
    }
    this.fly(`c${c.i}`, `q${c.queue}`, one ? `back ${held[0].id}` : `back ${held.length}`, 'bad');
    const said = [`The broker sees the connection close and puts ${msgs(held)} back near ${one ? 'its old place' : 'their old places'} in the queue.`];
    const often = held.find(m => m.returns === 2);
    if (often) said.push(`Message ${often.id} has now come back twice. A classic queue sets no limit: a message that always crashes its consumer (a poison message) would come back for ever.`);
    return said;
  }

  crash(c, lead = `${c.name} crashes.`) {
    if (!c.up) return;
    c.up = false;
    const said = [lead, ...this.close(c), ...this.dispatch()];
    this.say(said.join(' '), 'bad');
  }

  toggle(i) {
    const c = this.consumers[i];
    if (c.up) { this.crash(c); return; }
    c.up = true;
    this.say([`${c.name} starts again with empty memory and subscribes again.`, ...this.dispatch()].join(' '), '');
  }

  /** Crash at the moment the work on a message ends, before an ack can leave. */
  arm(i) {
    const c = this.consumers[i];
    if (!c.up) return;
    c.armed = !c.armed;
    const what = this.ack === 'auto' ? '' : ', before it sends the ack';
    this.say(!c.armed ? `${c.name} will not crash after its work.`
      : c.job ? `${c.name} will crash as soon as it finishes message ${c.held[0].id}${what}.`
        : `${c.name} will crash as soon as it finishes its next message${what}.`, '');
  }

  setSlow(i) {
    const c = this.consumers[i];
    c.slow = !c.slow;
    this.say(`From the next message it starts, ${c.name} needs ${num(this.time(c))} s for each.`, '');
  }

  setConsumers(n) {
    n = Math.max(1, Math.min(MOST, n));
    while (this.consumers.length < n) {
      const c = this.create(this.consumers.length);
      this.consumers.push(c);
      const q = this.queues[c.queue];
      this.say([`${c.name} starts and subscribes to the ${q.name.replace('Queue', 'queue')}.`, ...this.dispatch(), ...this.stuck(q)].join(' '), '');
    }
    while (this.consumers.length > n) {
      const c = this.consumers.pop(), lost = this.queues[c.queue].lost;
      // close() runs after the consumer has left the list, so nothing is sent back to it.
      const said = [`${c.name} is shut down.`, ...(c.up ? this.close(c) : []), ...this.dispatch()];
      this.say(said.join(' '), this.queues[c.queue].lost > lost ? 'bad' : '');
    }
  }

  setRate(rate) {
    this.rate = rate;
    this.until = Math.min(this.until, 1 / rate);
    this.say(`The stream ${this.stream ? 'now sends' : 'will send'} ${num(rate)} a second.`, '');
  }

  setWork(work) {
    this.work = work;
    this.say(`Each message started from now takes ${num(work)} s${this.consumers.some(c => c.slow) ? `, or ${num(work * SLOW)} s on a slow consumer` : ''}.`, '');
  }
}

export const VIEWS = {
  speed: { label: 'Backlog', settings: { rate: 2, work: 1, consumers: 2, prefetch: 1 }, intro: 'Press Start stream. Then change the number of consumers and watch the ready count. Step follows one event at a time. Times are examples: the network takes none here, and the producer asks the broker to confirm each message.' },
  crash: { label: 'Crashes', settings: { rate: 1, work: 2, consumers: 2, prefetch: 2 }, intro: 'Press Send 10, then press Crash on a consumer while it works. Try both ways to acknowledge. With acks after the work, each consumer holds at most 2 messages here.' },
  share: { label: 'Prefetch', settings: { rate: 1, work: 1, consumers: 2, prefetch: 0, slow: [1] }, intro: 'With two or more consumers, C2 starts slow. Press Send 10 and watch where the messages wait. Then change the prefetch and send again.' },
  fanout: { label: 'Pub/sub', settings: { rate: 1, work: 1, consumers: 2, prefetch: 1 }, intro: 'Send 1 with one queue, then choose Fanout and send again. With fanout, each subscriber gets its own copy.' },
};

class MessageQueueViz extends Viz {
  heading = 'A queue between a producer and its consumers';
  view = 'speed';
  settings = Object.fromEntries(Object.entries(VIEWS).map(([id, v]) => [id, { ...v.settings, ack: 'manual', fanout: false }]));
  intro = VIEWS.speed.intro;

  controls() {
    const wrap = el => { el.lastChild.style.flexWrap = 'wrap'; return el; };
    // A setting that a consumer fixes when it subscribes starts the simulation again.
    const restart = (key, value, why) => { this.settings[this.view][key] = value; this.reset(); this.log(why); };
    const live = (key, value, run) => { this.settings[this.view][key] = value; this.act(run); };
    const s = view => this.settings[view];
    const consumers = view => this.choice('Consumers', [1, 2, 3, 4].map(n => [n, String(n)]), s(view).consumers, v => live('consumers', v, () => this.sim.setConsumers(v)));
    this.groups = {
      speed: [
        this.choice('Stream, per second', [[0.5, '0.5'], [1, '1'], [2, '2'], [4, '4']], s('speed').rate, v => live('rate', v, () => this.sim.setRate(v))),
        consumers('speed'),
        this.choice('Work takes', [[0.5, '0.5 s'], [1, '1 s'], [2, '2 s']], s('speed').work, v => live('work', v, () => this.sim.setWork(v))),
      ],
      crash: [
        wrap(this.choice('Acknowledge', [['manual', 'After the work'], ['auto', 'On delivery']], 'manual', v => restart('ack', v,
          v === 'auto' ? 'Started again with automatic acknowledgement: the broker deletes a message as soon as it sends it. Prefetch has no effect in this mode.'
            : 'Started again with manual acknowledgement: a consumer sends an ack after its work.'))),
        consumers('crash'),
      ],
      share: [
        wrap(this.choice('Prefetch', [[1, '1'], [5, '5'], [0, 'No limit']], 0, v => restart('prefetch', v,
          `Started again. Each consumer now subscribes with ${v ? `prefetch ${v}: at most ${many(v, 'unacked message')}` : 'no prefetch limit'}.`))),
        consumers('share'),
      ],
      fanout: [
        wrap(this.choice('Delivery', [[false, 'One queue'], [true, 'Fanout']], false, v => restart('fanout', v,
          v ? 'Started again with a fanout exchange: the Email and Stats subscribers each have a queue of their own.' : 'Started again with one queue that all consumers share.'))),
        consumers('fanout'),
      ],
    };
    const view = wrap(this.choice('Look at', Object.entries(VIEWS).map(([id, v]) => [id, v.label]), this.view, v => { this.view = v; this.intro = VIEWS[v].intro; this.reset(); }));
    view.style.flexBasis = '100%';
    return [view, ...Object.values(this.groups).flat()];
  }

  nodes() {
    const button = (run, text = '') => h('button', { type: 'button', class: 'viz-btn', style: 'white-space: normal', onclick: () => this.act(run) }, text);
    const line = () => h('span', { class: 'viz-label' });
    const card = (lines, buttons) => {
      const name = h('p', { class: 'viz-name' }), big = h('strong', {}), rows = Array.from({ length: lines }, line);
      return { name, big, rows, buttons, box: h('div', { class: 'viz-node' }, name, big, rows, buttons.length > 0 && h('div', { class: 'viz-buttons', style: 'flex-direction: column' }, buttons)) };
    };
    const stream = button(() => {
      if (this.sim.stream && this.mode === 'play') this.setMode('finish'); // or Play would start it again
      this.sim.setStream(!this.sim.stream);
    });
    this.el = {
      producer: card(1, [button(() => this.sim.send(1), 'Send 1'), button(() => this.sim.send(10), 'Send 10'), stream]),
      stream,
      queues: [card(6, []), card(6, [])],
      consumers: Array.from({ length: MOST }, (_, i) => {
        const power = button(() => this.sim.toggle(i)), arm = button(() => this.sim.arm(i)), slow = button(() => this.sim.setSlow(i));
        return { ...card(2, [power, arm, slow]), power, arm, slow };
      }),
    };
    const column = (cards, style) => h('div', { class: 'viz-column', style }, cards.map(c => c.box));
    return [
      column([this.el.producer]),
      column(this.el.queues),
      column(this.el.consumers, 'grid-auto-flow: row; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); gap: .75rem'),
    ];
  }

  init() { this.sim = new MessageQueue(this.settings[this.view], (text, kind) => this.log(text, kind)); }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() {
    if (this.sim.full) return false;
    if (this.view === 'share') this.sim.send(10);
    else if (this.mode === 'play') this.sim.setStream(true);
    else this.sim.send(1);
    return true;
  }

  render() {
    const { sim, el, view } = this;
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    for (const [id, groups] of Object.entries(this.groups)) for (const g of groups) g.hidden = id !== view;
    const auto = sim.ack === 'auto';
    const list = items => {
      const shown = items.slice(0, 6).map(m => `${m.id}${m.redelivered ? '*' : ''}`).join(' ');
      return `${shown}${items.length > 6 ? ` +${items.length - 6}` : ''}`;
    };

    set(el.producer.name, 'Producer');
    set(el.producer.big, `${sim.sent} sent`);
    set(el.producer.rows[0], sim.stream ? `Streaming ${num(sim.rate)} a second` : 'No stream');
    set(el.stream, sim.stream ? 'Stop stream' : 'Start stream');

    el.queues.forEach((node, n) => {
      const q = sim.queues[n];
      node.box.hidden = !q;
      if (!q) return;
      set(node.name, q.name);
      set(node.big, `${q.ready.length} ready`);
      set(node.rows[0], q.ready.length ? `Next: ${list(q.ready)}` : 'Nothing waiting here');
      set(node.rows[1], `${sim.unacked(q)} unacked`);
      set(node.rows[2], `${q.acked} ${auto ? 'deleted on delivery' : 'acked, deleted'}`);
      const r = sim.rates(q);
      const trend = { none: '', grows: 'Backlog grows.', level: 'Level at best.', shrinks: 'Can keep up.' }[r.trend];
      set(node.rows[3], view === 'speed' || view === 'fanout' ? `Stream ${num(r.into)}/s. Can do up to ${num(r.out)}/s. ${trend}` : '');
      set(node.rows[4], view === 'crash' ? `${q.twice} done twice, ${q.lost} lost` : '');
      set(node.rows[5], q.ready.some(m => m.redelivered) ? '* redelivered' : '');
      node.box.dataset.state = q.lost ? 'bad' : q.ready.length ? 'here' : '';
    });

    el.consumers.forEach((node, i) => {
      const c = sim.consumers[i];
      node.box.hidden = !c;
      if (!c) return;
      set(node.name, sim.fanout ? `${c.name}, ${c.queue ? 'Stats' : 'Email'}` : c.name);
      set(node.big, !c.up ? 'Crashed' : c.job ? `Working: ${c.held[0].id}${c.held[0].redelivered ? '*' : ''}` : 'Idle');
      const rest = c.held.slice(1);
      set(node.rows[0], rest.length ? `Holds next: ${list(rest)}` : 'Holds no more');
      set(node.rows[1], `${c.done} done${c.slow ? ', slow' : ''}${c.armed ? ', will crash' : ''}`);
      node.box.dataset.state = !c.up ? 'bad' : c.job ? 'here' : '';
      node.power.hidden = node.arm.hidden = view !== 'crash';
      node.slow.hidden = view !== 'share' && view !== 'speed';
      const label = (b, text) => { set(b, text); b.setAttribute('aria-label', `${text}, ${c.name}`); };
      label(node.power, c.up ? 'Crash' : 'Restart');
      label(node.arm, c.armed ? 'Cancel crash' : 'Crash after work');
      node.arm.setAttribute('aria-disabled', !c.up);
      label(node.slow, c.slow ? 'Make fast' : 'Make slow');
    });

    for (const node of [el.producer, ...el.queues, ...el.consumers]) for (const row of node.rows) row.hidden = !row.textContent;

    const boxes = el.consumers.slice(0, sim.consumers.length), group = boxes[0].box.parentElement;
    const queue = el.queues[0].box, column = queue.parentElement;
    const across = group.offsetLeft >= column.offsetLeft + column.offsetWidth;
    // Stacked, as on a phone, one shared queue has one wire to all consumers.
    const target = c => (across || sim.fanout ? boxes[c.i].box : group);
    const wires = [
      ...sim.queues.map((q, n) => ({ a: el.producer.box, b: el.queues[n].box })),
      ...(across || sim.fanout
        ? sim.consumers.filter(c => across || c.i < 2).map(c => ({ a: el.queues[c.queue].box, b: boxes[c.i].box, off: !c.up }))
        : [{ a: queue, b: group }]),
    ];
    const at = id => {
      if (id === 'producer') return el.producer.box;
      const c = sim.consumers[Number(id.slice(1))];
      return id[0] === 'q' ? el.queues[Number(id.slice(1))].box : c && target(c);
    };
    this.draw(wires, sim.flights.filter(f => f.age >= 0).map(f => ({ a: at(f.from), b: at(f.to), t: f.age / FLY, text: f.text, kind: f.kind })).filter(m => m.a && m.b));
  }
}
define('message-queue', MessageQueueViz);
