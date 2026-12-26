// One stream of requests through one of five rate limiting algorithms: token bucket, leaky bucket
// as a queue, fixed window, sliding log and sliding window counter. Also two limiter copies that
// each count alone. Time is kept in whole tenths of a second and tokens in whole hundredths.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const WINDOW = 100; // tenths of a second: the limit is "so many requests in 10 s"
export const ONE = 100; // units in one token, so a tick adds exactly `limit` units
const PACE = 20; // ticks in one second on screen: the clock runs at twice real speed
const FLY = 0.5; // seconds a moving label stays on screen

const sec = t => `${(t / 10).toFixed(1)} s`;
const dec = n => (n / 100).toFixed(2);
const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** How many of the sorted or unsorted times fall in (t - 10 s, t]. */
const recent = (times, t) => times.filter(x => x > t - WINDOW && x <= t).length;

/** The arrival times of a traffic pattern that starts after `now`, in tenths of a second. */
export function pattern(name, limit, now) {
  const second = Math.floor(now / 10) * 10 + 10; // the next whole second
  if (name === 'steady') return Array.from({ length: 30 }, (_, i) => second + i * 10);
  if (name === 'burst') {
    const n = Math.max(2 * limit, 10) + 2;
    const run = from => Array.from({ length: n }, (_, i) => from + i);
    return [...run(second), ...run(second + 200)];
  }
  // 'edge': the limit just before a window boundary, the limit again from the boundary on.
  const edge = Math.ceil((now + limit + 1) / WINDOW) * WINDOW;
  return [...Array.from({ length: 2 * limit }, (_, i) => edge - limit + i), edge + 20, edge + 40];
}

/**
 * The simulation, with no drawing. algo: 'token', 'leaky', 'fixed', 'log' or 'sliding'. limit:
 * requests in 10 s. size: bucket capacity or queue places. copies: 1 or 2. say(text, kind)
 * receives the story. Whatever falls due at one instant happens before a request of that instant.
 */
export class RateLimiter {
  constructor({ algo = 'token', limit = 5, size = 5, copies = 1, traffic = 'burst' } = {}, say = () => {}) {
    Object.assign(this, { algo, limit, size, traffic, say });
    this.now = 0;
    this.sent = 0;
    this.refused = 0;
    this.most = 0; // the most requests that reached the API in any 10 s
    this.passes = []; // times at which a request reached the API
    this.refusals = [];
    this.arrivals = [];
    this.gap = (WINDOW) / limit; // ticks between two departures of the leaky queue
    this.copies = Array.from({ length: copies }, (_, i) => ({
      name: copies === 1 ? 'The limiter' : `Copy ${'AB'[i]}`,
      units: size * ONE, // token bucket
      queue: [], free: 0, // leaky queue: who waits, and the earliest next departure
      window: 0, count: 0, prev: 0, // fixed and sliding window
      times: [], // sliding log
      passed: [], // what really passed this copy, for the truth beside an estimate
    }));
  }

  /** The most that one limiter could pass in 10 s, if it is one that keeps to a ceiling. */
  get ceiling() { return this.algo === 'token' ? this.size + this.limit - 1 : this.limit; }
  get waiting() { return this.copies.reduce((n, c) => n + c.queue.length, 0); }
  get busy() { return this.arrivals.length > 0 || this.copies.some(c => this.due(c) !== null); }

  /** Starts the traffic pattern. False while the last one is still being sent. */
  start() {
    if (this.arrivals.length) return false;
    this.arrivals = pattern(this.traffic, this.limit, this.now);
    const what = {
      steady: 'one request each second, 30 in all',
      burst: `${this.arrivals.length / 2} requests 0.1 s apart, then the same again 20 s later`,
      edge: `${this.limit} requests just before ${sec(this.arrivals[this.limit])}, ${this.limit} more from that instant, then one 2 s and one 4 s after it`,
    }[this.traffic];
    const split = this.copies.length > 1 ? ' Requests go to Copy A and Copy B in turn. Each counts alone, with the full limit.' : '';
    this.say(`The traffic starts: ${what}.${split}`);
    return true;
  }

  /** One request, right now. */
  send() {
    this.settle();
    this.arrive();
  }

  /** Moves time on by at most `ticks`. Stops at the first event and returns true. */
  advance(ticks) {
    const target = this.now + ticks;
    for (;;) {
      let at = this.arrivals.length ? this.arrivals[0] : Infinity, copy = null;
      for (const c of this.copies) {
        const t = this.due(c);
        if (t !== null && t <= at) if (t < at || !copy) { at = t; copy = c; }
      }
      if (at > target) {
        if (this.busy) this.move(target);
        return false;
      }
      this.move(at);
      if (!copy) { this.arrivals.shift(); this.arrive(); return true; }
      if (this.happen(copy)) return true;
    }
  }

  settle() {
    for (const c of this.copies) while (this.due(c) !== null && this.due(c) <= this.now) this.happen(c);
  }

  move(t) {
    for (const c of this.copies) c.units = Math.min(this.size * ONE, c.units + this.limit * (t - this.now));
    this.now = t;
  }

  /** When something next changes in a copy by itself, or null when it is at rest. */
  due(c) {
    switch (this.algo) {
      case 'token': { const room = this.size * ONE - c.units; return room ? this.now + Math.ceil(room / this.limit) : null; }
      case 'leaky': return c.queue.length || c.free > this.now ? c.free : null;
      case 'fixed': return c.count ? (c.window + 1) * WINDOW : null;
      case 'sliding': return c.count || c.prev ? (c.window + 1) * WINDOW : null;
      default: return c.times.length ? c.times[0] + WINDOW : null;
    }
  }

  /** The thing that is due in a copy. True when there is something to tell. */
  happen(c) {
    const at = `At ${sec(this.now)}`, name = c.name === 'The limiter' ? 'the limiter' : c.name;
    if (this.algo === 'token') {
      this.say(`${at} the bucket of ${name} is full: ${many(this.size, 'token')}. It saves no more, however long the client is quiet.`);
    } else if (this.algo === 'leaky') {
      if (!c.queue.length) return false; // the gap after the last departure is over
      const r = c.queue.shift();
      c.free = this.now + this.gap;
      this.pass(c, r.id, `${at} request ${r.id} leaves the queue of ${name} after waiting ${sec(this.now - r.at)}. ${c.queue.length || 'None'} still waiting.`, true);
    } else if (this.algo === 'log') {
      let n = 0;
      const old = c.times[0];
      while (c.times[0] === old) { c.times.shift(); n++; }
      this.say(`${at}, 10 s have passed since ${sec(old)}. ${n === 1 ? 'That stored time' : `${n} stored times`} of ${name} ${n === 1 ? 'is' : 'are'} removed. ${c.times.length} left.`);
    } else {
      const count = c.count;
      this.roll(c, this.now);
      if (this.algo === 'fixed') this.say(`${at} a new window starts. The count of ${name} goes from ${count} back to 0.`);
      else this.say(`${at} a new window starts in ${name}. The previous count is now ${c.prev}, and the current count is 0.`);
    }
    return true;
  }

  roll(c, t) {
    const window = Math.floor(t / WINDOW);
    if (window === c.window) return;
    c.prev = window === c.window + 1 ? c.count : 0;
    c.count = 0;
    c.window = window;
  }

  /** The sliding counter's estimate in hundredths: previous count, weighted, plus the current one. */
  estimate(c, t = this.now) {
    const window = Math.floor(t / WINDOW);
    const prev = window === c.window ? c.prev : window === c.window + 1 ? c.count : 0;
    const count = window === c.window ? c.count : 0;
    const weight = WINDOW - (t % WINDOW);
    return { prev, count, weight, total: prev * weight + count * WINDOW };
  }

  /** Would a copy take a request at time t, if nothing else reached it before? */
  can(c, t) {
    switch (this.algo) {
      case 'token': return Math.min(this.size * ONE, c.units + this.limit * (t - this.now)) >= ONE;
      case 'leaky': return c.queue.length < this.size || t >= c.free;
      case 'fixed': return Math.floor(t / WINDOW) !== c.window || c.count < this.limit;
      case 'sliding': return this.estimate(c, t).total + 100 <= this.limit * 100;
      default: return recent(c.times, t) < this.limit;
    }
  }

  earliest(c) {
    let t = this.now + 1;
    while (!this.can(c, t)) t++;
    return t;
  }

  arrive() {
    const id = ++this.sent, i = (id - 1) % this.copies.length, c = this.copies[i];
    this.fly('client', i, `#${id}`, 'ask');
    const lead = `${sec(this.now)}: request ${id}${this.copies.length > 1 ? ` goes to ${c.name}` : ''}.`;
    const refuse = why => {
      this.refused++;
      this.refusals.push(this.now);
      this.fly(i, 'client', '429', 'bad', FLY);
      this.say(`${lead} ${why} Refused with status 429 (too many requests). ${this.algo === 'leaky' ? 'A place opens' : 'The earliest a new request can pass here is'} at ${sec(this.earliest(c))}.`, 'bad');
    };
    const limit = this.limit;

    if (this.algo === 'token') {
      if (c.units < ONE) return refuse(`The bucket holds ${dec(c.units)} tokens and a request needs 1.`);
      c.units -= ONE;
      return this.pass(c, id, `${lead} It takes 1 token and passes. ${dec(c.units)} tokens left.`);
    }
    if (this.algo === 'leaky') {
      if (!c.queue.length && this.now >= c.free) {
        c.free = this.now + this.gap;
        return this.pass(c, id, `${lead} Nobody is waiting and the last departure is long enough ago, so it passes at once.`);
      }
      if (c.queue.length >= this.size) return refuse(`The queue is full, with ${c.queue.length} waiting.`);
      c.queue.push({ id, at: this.now });
      this.say(`${lead} It waits in place ${c.queue.length} of ${this.size}, and leaves at ${sec(c.free + (c.queue.length - 1) * this.gap)}.`);
      return;
    }
    if (this.algo === 'log') {
      const held = c.times.length;
      if (held >= limit) return refuse(`The log holds ${held} times from the last 10 s, and the limit is ${limit}.`);
      c.times.push(this.now);
      return this.pass(c, id, `${lead} The log holds ${held} of ${limit} times, so it passes. Its time, ${sec(this.now)}, is stored.`);
    }
    this.roll(c, this.now);
    const span = `the window from ${c.window * 10} s to ${c.window * 10 + 10} s`;
    if (this.algo === 'fixed') {
      if (c.count >= limit) return refuse(`In ${span} the count is already ${c.count} of ${limit}.`);
      c.count++;
      return this.pass(c, id, `${lead} In ${span} the count becomes ${c.count} of ${limit}, so it passes.`);
    }
    const e = this.estimate(c);
    const sum = `Estimate: ${e.prev} × ${dec(e.weight)} + ${e.count} = ${dec(e.total)}.`;
    const truth = recent(c.passed, this.now);
    if (e.total + 100 > limit * 100) {
      return refuse(`${sum} One more makes ${dec(e.total + 100)}, over ${limit}.${truth < limit ? ` In truth only ${truth} passed here in the last 10 s: an exact log would take this one.` : ''}`);
    }
    c.count++;
    this.pass(c, id, `${lead} ${sum} One more makes ${dec(e.total + 100)}, not over ${limit}, so it passes.`);
  }

  /** A request reaches the API. */
  pass(c, id, text, queued = false) {
    c.passed.push(this.now);
    this.passes.push(this.now);
    const i = this.copies.indexOf(c), all = recent(this.passes, this.now), own = recent(c.passed, this.now);
    this.most = Math.max(this.most, all);
    this.fly(i, 'api', `#${id}`, 'answer', queued ? 0 : FLY);
    let more = '';
    if (own > this.limit && this.algo === 'fixed') more = ` That makes ${own} passed here in the last 10 s, over the limit of ${this.limit}: each window saw only its own share.`;
    if (own > this.limit && this.algo === 'sliding') more = ` In truth ${own} have now passed here in the last 10 s, over ${this.limit}. The estimate assumes the previous window was even, and it was not.`;
    if (this.copies.length > 1 && all > this.ceiling) {
      const than = this.algo === 'token' ? `One bucket could pass at most ${this.ceiling} in that time` : `The limit is ${this.limit}`;
      more += ` Both copies together have passed ${all} in the last 10 s. ${than}.`;
    }
    this.say(text + more, more ? 'bad' : 'ok');
  }

  /** Overridden by the drawing: a request on its way. */
  fly() {}
}

const ALGOS = [['token', 'Token bucket'], ['leaky', 'Leaky queue'], ['fixed', 'Fixed window'], ['log', 'Sliding log'], ['sliding', 'Sliding counter']];
const TRAFFIC = [['steady', 'Steady'], ['burst', 'Bursts'], ['edge', 'Window edge']];
const RULES = {
  token: s => `Refill: 1 token every ${sec(s.gap)}, up to ${s.size}. A request takes 1.`,
  leaky: s => `1 request leaves at most every ${sec(s.gap)}. Up to ${s.size} wait.`,
  fixed: () => 'A request at exactly 10.0 s belongs to the new window.',
  log: () => 'A stored time stops counting exactly 10 s later.',
  sliding: () => 'Previous count × share of it still inside the last 10 s, plus current count.',
};
const BINS = 22;

const meter = cells => h('div', { style: 'display: flex; flex-wrap: wrap; gap: 3px; margin: .35rem 0' }, cells);
const cell = (fill, text = '') => h('span', {
  style: `display: grid; place-items: center; min-width: 1.35rem; height: 1.35rem; padding: 0 .15rem; border: 1px solid var(--edge); border-radius: 4px; font-size: .75rem; font-weight: 600; color: ${fill >= 100 ? 'var(--bg)' : 'var(--strong)'}; background: ${fill >= 100 ? 'var(--here)' : `linear-gradient(to top, color-mix(in srgb, var(--here) 45%, transparent) ${fill}%, transparent ${fill}%)`}`,
}, text);
const line = text => h('p', { style: 'color: var(--muted); font-size: .875rem' }, text);

class RateLimiterViz extends Viz {
  heading = 'One client, one limit, five algorithms';
  intro = 'Press Run traffic, Play or Step. Send one adds a request of your own at any moment.';
  settings = { algo: 'token', limit: 5, size: 5, copies: 1, traffic: 'burst' };

  controls() {
    const set = key => v => { this.settings[key] = v; this.reset(); };
    const options = list => list.map(n => [n, String(n)]);
    const pick = (label, key, list) => {
      const el = this.choice(label, list, this.settings[key], set(key));
      el.lastChild.style.flexWrap = 'wrap';
      return el;
    };
    this.sizes = pick('Capacity', 'size', options([3, 5, 10]));
    return [pick('Algorithm', 'algo', ALGOS), pick('Limit in 10 s', 'limit', options([2, 5, 10])), this.sizes,
      pick('Traffic', 'traffic', TRAFFIC), pick('Counting', 'copies', [[1, 'One shared'], [2, 'Two copies']])];
  }

  nodes() {
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) }, text);
    const card = (name, ...more) => {
      const title = h('p', { class: 'viz-name' }, name), note = h('span', { class: 'viz-label' }), value = h('strong', {}), body = h('div', {});
      return { title, note, value, body, box: h('div', { class: 'viz-node' }, title, note, value, body, more) };
    };
    const send = button('Send one', () => this.sim.send()), run = button('Run traffic', () => this.sim.start());
    const chart = h('div', { role: 'img', style: 'position: relative; height: 9.5rem; margin: .25rem 0' });
    const legend = line('Each column is 1 s. Above the line: reached the API. Below: refused. The clock runs at twice real speed.');
    this.el = {
      client: card('Client', h('div', { class: 'viz-buttons', style: 'flex-wrap: wrap' }, send, run)),
      limiters: [card(''), card('')],
      api: card('API'),
      chart, send, run,
      time: h('div', { class: 'viz-node', style: 'grid-column: 1 / -1; min-width: 0' }, chart, legend),
    };
    const column = (...cards) => h('div', { class: 'viz-column' }, cards.map(c => c.box));
    return [column(this.el.client), column(...this.el.limiters), column(this.el.api), this.el.time];
  }

  init() {
    this.flights = [];
    this.carry = 0;
    this.drawn = '';
    this.sim = new RateLimiter(this.settings, (text, kind) => this.log(text, kind));
    this.sim.fly = (from, to, text, kind, after = 0) => this.flights.push({ from, to, text, kind, age: -after });
  }

  tick(dt) {
    for (const f of this.flights) f.age += dt;
    this.flights = this.flights.filter(f => f.age < FLY);
    if (!this.sim.busy) return false;
    this.carry += dt * PACE;
    const ticks = Math.floor(this.carry);
    this.carry -= ticks;
    const hit = this.sim.advance(ticks);
    if (hit) this.carry = 0;
    return hit;
  }

  get busy() { return this.sim.busy || this.flights.length > 0; }
  next() { return this.sim.start(); }

  inside(c) {
    const { sim } = this;
    if (sim.algo === 'token') {
      return [`${dec(c.units)} tokens`, meter(Array.from({ length: sim.size }, (_, i) => cell(Math.max(0, Math.min(100, c.units - i * ONE)))))];
    }
    if (sim.algo === 'leaky') {
      return [`${c.queue.length} waiting`, meter(Array.from({ length: sim.size }, (_, i) => cell(c.queue[i] ? 100 : 0, c.queue[i] ? String(c.queue[i].id) : ''))),
        line(c.queue.length ? `Next leaves at ${sec(c.free)}` : c.free > sim.now ? `Way free at ${sec(c.free)}` : 'Way free')];
    }
    if (sim.algo === 'fixed') {
      const window = Math.floor(sim.now / WINDOW), count = window === c.window ? c.count : 0;
      return [`${count} of ${sim.limit}`, meter(Array.from({ length: sim.limit }, (_, i) => cell(i < count ? 100 : 0))),
        line(`Window ${window * 10} s to ${window * 10 + 10} s`)];
    }
    if (sim.algo === 'log') {
      return [`${c.times.length} of ${sim.limit}`, meter(c.times.map(t => cell(0, sec(t)))), line(`Stored times: ${c.times.length}`)];
    }
    const e = sim.estimate(c);
    return [`${dec(e.total)} of ${sim.limit}`, meter([]), line(`Previous: ${e.prev} × ${dec(e.weight)}`), line(`Current: ${e.count}`), line('Stored: 2 numbers')];
  }

  chart() {
    const { sim } = this, start = Math.max(0, Math.floor(sim.now / 10) - (BINS - 5));
    const x = t => `${(t / 10 - start) / BINS * 100}%`;
    const at = style => h('span', { style: `position: absolute; ${style}` });
    const parts = [];
    const from = sim.algo === 'fixed' ? Math.floor(sim.now / WINDOW) * WINDOW : sim.algo === 'log' || sim.algo === 'sliding' ? sim.now - WINDOW : null;
    if (from !== null) {
      const left = Math.max(from, start * 10), right = sim.algo === 'fixed' ? from + WINDOW : sim.now;
      parts.push(at(`left: ${x(left)}; width: ${(Math.min(right, (start + BINS) * 10) - left) / 10 / BINS * 100}%; top: 0; bottom: 1.2rem; background: var(--tint)`));
    }
    for (let t = Math.ceil(start / 10) * 10; t < start + BINS; t += 10) {
      parts.push(at(`left: ${x(t * 10)}; top: 0; bottom: 1.2rem; border-left: 1px dashed var(--edge)`));
      parts.push(h('span', { style: `position: absolute; left: ${x(t * 10)}; bottom: 0; font-size: .75rem; color: var(--muted)` }, `${t} s`));
    }
    parts.push(at('left: 0; right: 0; top: 4.15rem; border-top: 1px solid var(--edge)'));
    const bars = (times, up) => {
      for (let s = start; s < start + BINS; s++) {
        const n = times.filter(t => Math.floor(t / 10) === s).length;
        if (!n) continue;
        const height = Math.min(n, 12) * 3.2;
        const place = up ? `bottom: calc(100% - 4.15rem)` : 'top: 4.15rem';
        parts.push(h('span', { style: `position: absolute; left: ${x(s * 10)}; width: ${100 / BINS}%; ${place}; display: flex; flex-direction: ${up ? 'column' : 'column-reverse'}; align-items: center; font-size: .75rem; line-height: 1.2; color: var(--strong)` },
          String(n), h('span', { style: `width: 70%; height: ${height}px; background: var(${up ? '--ok' : '--bad'})` })));
      }
    };
    bars(sim.passes, true);
    bars(sim.refusals, false);
    parts.push(at(`left: ${x(sim.now)}; top: 0; bottom: 1.2rem; border-left: 2px solid var(--here)`));
    this.el.chart.replaceChildren(...parts);
    this.el.chart.setAttribute('aria-label', `Time line. At ${sec(sim.now)}: ${sim.passes.length} requests reached the API and ${sim.refused} were refused. The log gives each time.`);
  }

  render() {
    const { sim, el } = this;
    const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const bucket = sim.algo === 'token';
    this.sizes.hidden = !bucket && sim.algo !== 'leaky';
    put(this.sizes.firstChild, bucket ? 'Bucket capacity' : 'Queue places');

    const wide = this.stage.clientWidth > 560;
    this.stage.style.gridTemplateColumns = wide ? '8.5rem minmax(0, 15rem) 8.5rem' : 'minmax(0, 1fr)';
    this.stage.style.rowGap = wide ? '1.25rem' : '2.75rem';

    el.send.setAttribute('aria-label', 'Send one request');
    el.run.setAttribute('aria-disabled', sim.arrivals.length > 0);

    // The cards and the chart change only when the state does, not on every frame.
    const state = JSON.stringify([sim.now, sim.sent, sim.copies.map(c => [c.units, c.queue.length, c.window, c.count, c.prev, c.times.length])]);
    if (state !== this.drawn) {
      this.drawn = state;
      put(el.client.note, `Clock ${sec(sim.now)}`);
      put(el.client.value, `${sim.sent} sent`);
      el.client.body.replaceChildren(line(`${sim.refused} refused`));
      el.limiters.forEach((card, i) => {
        const c = sim.copies[i];
        card.box.hidden = !c;
        if (!c) return;
        put(card.title, sim.copies.length === 1 ? 'Shared limiter' : c.name);
        put(card.note, RULES[sim.algo](sim));
        const [value, ...body] = this.inside(c);
        put(card.value, value);
        card.body.replaceChildren(...body);
      });
      put(el.api.note, 'Received');
      put(el.api.value, many(sim.passes.length, 'request'));
      el.api.body.replaceChildren(line(`Most in any 10 s: ${sim.most}`), line(sim.algo === 'token' ? `Burst ${sim.size}, then ${sim.limit} per 10 s` : `Limit: ${sim.limit} in 10 s`));
      el.api.box.dataset.state = sim.most > sim.ceiling ? 'bad' : '';
      this.chart();
    }

    const box = end => (end === 'client' ? el.client : end === 'api' ? el.api : el.limiters[end]).box;
    this.draw(
      sim.copies.flatMap((_, i) => [{ a: el.client.box, b: el.limiters[i].box }, { a: el.limiters[i].box, b: el.api.box }]),
      // One label on a wire at a time: the newest, so that a burst stays readable.
      [...new Map(this.flights.filter(f => f.age >= 0).map(f => [`${f.from} ${f.to}`, f])).values()]
        .map(f => ({ a: box(f.from), b: box(f.to), t: f.age / FLY, text: f.text, kind: f.kind })),
    );
  }
}
define('rate-limiter', RateLimiterViz);
