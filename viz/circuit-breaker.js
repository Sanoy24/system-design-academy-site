// A shop service with ten threads calls a reviews service through a circuit breaker. Shows threads filling up on a
// slow dependency, the three states of the breaker, the fallback answer, and what retries add. All numbers are
// example figures. One second of the model is one second on screen at speed 1.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

// Times are whole milliseconds.
export const THREADS = 10;
export const WINDOW = 10, MINIMUM = 5, THRESHOLD = 50;   // last calls kept, calls needed, % failed that opens
export const WAIT = 5000, TRIALS = 3;                    // open time, calls let through when half-open
export const HEALTHY = 200, SLOW = 30000, REFUSED = 100;  // how long Reviews takes
export const PAUSE = 200, ATTEMPTS = 3;                  // before a retry; first call plus two retries
export const SPACING = 400, OTHER = 300;                 // between requests of a stream; a request without Reviews
// Retry budget, in tenths: each request earns 0.2 of a retry, at most 2 retries are saved up.
const EARN = 2, COST = 10, CAP = 20;
const FLIGHT = 400;                                      // how long a message is drawn

const secs = ms => `${(ms / 1000).toLocaleString('en', { maximumFractionDigits: 1 })} s`;
const STATE = { closed: 'closed', open: 'open', half: 'half-open' };

/** The simulation, with no drawing. dep: 'healthy', 'slow' or 'down'. say(text, kind) receives the story. */
export class CircuitBreaker {
  constructor({ dep = 'healthy', breaker = true, timeout = 5000, retry = 'none' } = {}, say = () => {}) {
    Object.assign(this, { dep, breaker, timeout, retry, speak: say });
    this.said = 0;
    this.now = 0;
    this.events = [];
    this.flights = [];
    this.threads = [];         // one entry for each busy thread: the request it works on
    this.made = 0;             // requests that need Reviews
    this.calls = 0;            // calls that reached the network
    this.full = 0; this.fallbacks = 0; this.turnedAway = 0; this.others = 0;
    this.held = 0;             // thread-milliseconds spent on Reviews since the breaker last closed
    this.total = 0;            // the same since the start
    this.budget = 0;
    this.epoch = 0;            // goes up at every change of the breaker
    this.close();
  }

  say(text, kind = '') { this.said++; this.speak(text, kind); }
  get busy() { return this.events.length > 0 || this.flights.length > 0; }
  get failures() { return this.window.filter(ok => !ok).length; }
  get rate() { return this.window.length ? Math.round(100 * this.failures / this.window.length) : 0; }
  get waitLeft() { return this.state === 'open' ? Math.max(0, this.openedAt + WAIT - this.now) : 0; }

  // ---- the breaker ----
  change(state) {
    this.state = state;
    this.epoch++;
    this.events = this.events.filter(e => e.type !== 'waited');
  }

  close() {
    this.change('closed');
    this.window = [];
    this.held = 0;
  }

  open(why, short) {
    this.short = short;
    this.change('open');
    this.openedAt = this.now;
    this.post({ type: 'waited' }, WAIT);
    this.say(`${why} The breaker opens. For ${secs(WAIT)} it refuses every call. Calls to Reviews have held threads for ${secs(this.held)} in total since it last closed.`, 'bad');
  }

  /** May this call go out? Returns the breaker's epoch, or false. */
  admit() {
    if (!this.breaker) return null;
    if (this.state === 'open') {
      if (this.waitLeft > 0) return false;
      this.change('half');
      this.window = [];
      this.trials = 0; this.passed = 0;
      this.say(`The wait is over, so this call makes the breaker half-open. It lets ${TRIALS} trial calls through and refuses the rest.`);
    }
    if (this.state === 'half') {
      if (this.trials >= TRIALS) return false;
      this.trials++;
    }
    return this.epoch;
  }

  /** Counts the result of a call, if the breaker is still where it was when the call went out. */
  record(epoch, ok) {
    if (!this.breaker) return;
    if (epoch !== this.epoch) {
      this.say(`The breaker does not count that result. The call went out before the breaker last changed, and it is now ${STATE[this.state]}.`);
      return;
    }
    if (this.state === 'half') {
      if (!ok) return this.open('A trial call failed.', 'A trial call failed');
      this.passed++;
      if (this.passed < TRIALS) return;
      this.close();
      this.say(`All ${TRIALS} trial calls succeeded. The breaker closes and starts with an empty window.`, 'ok');
      return;
    }
    this.window.push(ok);
    if (this.window.length > WINDOW) this.window.shift();
    const full = this.window.length >= MINIMUM;
    if (full && this.failures * 100 >= THRESHOLD * this.window.length) {
      this.open(`${this.failures} of the last ${this.window.length} calls failed: ${this.rate}%, and ${THRESHOLD}% is the limit.`, `${this.failures} of ${this.window.length} failed (${this.rate}%)`);
    }
  }

  // ---- requests ----
  post(event, ms) { this.events.push({ ...event, at: this.now + ms }); }
  fly(from, to, text, kind) { this.flights.push({ from, to, text, kind, start: this.now, end: this.now + FLIGHT }); }

  /** A stream of requests that need Reviews, the first one now. */
  send(n = 1) {
    for (let i = 0; i < n; i++) {
      if (i === 0) this.arrive();
      else this.post({ type: 'arrive' }, i * SPACING);
    }
    return true;
  }

  arrive() {
    const req = { n: ++this.made, attempt: 0 };
    this.budget = Math.min(CAP, this.budget + EARN);
    if (this.threads.length >= THREADS) {
      this.turnedAway++;
      this.say(`Request ${req.n} finds no free thread. All ${THREADS} are busy, so it gets an error.`, 'bad');
      return;
    }
    this.threads.push(req);
    this.attempt(req);
  }

  /** A request that does not need Reviews at all. */
  other() {
    if (this.threads.length >= THREADS) {
      this.turnedAway++;
      this.say(`A request that never calls Reviews finds no free thread either. It gets an error.`, 'bad');
      return true;
    }
    const req = { other: true };
    this.threads.push(req);
    this.post({ type: 'done', req }, OTHER);
    this.say('A request that does not need Reviews takes a thread.');
    return true;
  }

  free(req) { this.threads = this.threads.filter(x => x !== req); }

  fallback(req, why) {
    this.free(req);
    this.fallbacks++;
    this.say(`${why} Request ${req.n} gets the fallback: the page without reviews.`, 'bad');
  }

  attempt(req) {
    const epoch = this.admit();
    if (epoch === false) {
      this.fly('breaker', 'shop', 'no call', 'bad');
      const why = this.state === 'open' ? 'open' : `half-open and its ${TRIALS} trial places are taken`;
      this.fallback(req, `The breaker is ${why}, so request ${req.n} makes no ${req.attempt ? 'further call' : 'call'}.`);
      return;
    }
    req.attempt++;
    this.calls++;
    req.waiting = true;
    const [result, ms] = this.dep === 'down' ? ['refused', REFUSED]
      : this.dep === 'healthy' ? ['ok', HEALTHY]
      : ['timeout', this.timeout];    // a slow answer takes longer than any timeout offered here
    this.post({ type: 'result', req, epoch, result, ms }, ms);
    this.fly('breaker', 'dep', `call ${req.n}`, 'ask');
    this.say(`Request ${req.n} ${req.attempt > 1 ? `calls Reviews again (try ${req.attempt} of ${ATTEMPTS})` : 'takes a thread and calls Reviews'}.`);
  }

  result({ req, epoch, result, ms }) {
    req.waiting = false;
    const ok = result === 'ok';
    this.fly('dep', 'breaker', ok ? 'answer' : result, ok ? 'answer' : 'bad');
    if (ok) {
      this.free(req);
      this.full++;
      this.say(`Request ${req.n} gets reviews after ${secs(ms)}.`, 'ok');
      this.record(epoch, true);
      return;
    }
    this.say(result === 'timeout' ? `Request ${req.n} times out after ${secs(ms)}. A timeout is a failure.` : `Reviews refuses the connection for request ${req.n} after ${secs(ms)}. That is a failure.`, 'bad');
    this.record(epoch, false);
    if (this.retry !== 'none' && req.attempt < ATTEMPTS) {
      if (this.retry === 'retry' || this.budget >= COST) {
        if (this.retry === 'budget') this.budget -= COST;
        this.post({ type: 'again', req }, PAUSE);
        this.say(`Request ${req.n} will try again in ${secs(PAUSE)}. It keeps its thread meanwhile.`);
        return;
      }
      this.fallback(req, 'The retry budget is used up, so there is no retry.');
      return;
    }
    this.fallback(req, this.retry === 'none' ? 'There are no retries.' : `All ${ATTEMPTS} tries failed.`);
  }

  // ---- settings ----
  setDep(dep) {
    this.dep = dep;
    const what = { healthy: `answers in ${secs(HEALTHY)}`, slow: `takes ${secs(SLOW)} to answer, longer than either timeout`, down: 'refuses connections at once' }[dep];
    this.say(`Reviews now ${what}. This applies to calls made from now on.`, dep === 'healthy' ? 'ok' : 'bad');
  }

  setTimeout(timeout) {
    this.timeout = timeout;
    this.say(`Calls made from now on give up after ${secs(timeout)}.`);
  }

  setRetry(retry) {
    this.retry = retry;
    this.say({ none: 'A failed call is no longer tried again.', retry: `A failed call is now tried up to ${ATTEMPTS} times.`, budget: 'A failed call may be tried again only while the retry budget lasts.' }[retry]);
  }

  setBreaker(on) {
    this.breaker = on;
    this.close();
    this.say(on ? 'The breaker is on. It starts closed, with an empty window.' : 'The breaker is off. Every call goes to Reviews.');
  }

  // ---- time ----
  handle(e) {
    if (e.type === 'arrive') this.arrive();
    else if (e.type === 'result') this.result(e);
    else if (e.type === 'again') this.attempt(e.req);
    else if (e.type === 'done') { this.free(e.req); this.others++; this.say('The request without Reviews is answered.', 'ok'); }
    else this.say(`The ${secs(WAIT)} wait is over. The breaker stays open until the next call arrives, which will be a trial.`);
  }

  pass(to) {
    const spent = (to - this.now) * this.threads.filter(r => !r.other).length;
    this.held += spent;
    this.total += spent;
    this.now = to;
    this.flights = this.flights.filter(f => f.end > to);
  }

  /** Moves the clock forward, handling events in order. */
  advance(ms) {
    const target = this.now + ms;
    while (this.events.length) {
      const e = this.events.reduce((a, b) => (b.at < a.at ? b : a));
      if (e.at > target) break;
      this.events = this.events.filter(x => x !== e);
      this.pass(e.at);
      this.handle(e);
    }
    this.pass(target);
  }

  tick(dt) {
    const before = this.said;
    this.advance(Math.round(dt * 1000));
    return this.said > before;
  }

  /** Runs until nothing is on its way. For tests. */
  run() { while (this.busy) this.advance(100); }
}

const square = (fill, edge) => `display: grid; place-items: center; height: 1.1rem; border-radius: 3px; font-size: .75rem; font-weight: 700; color: var(--bg); background: ${fill}; border: 1px solid ${edge}`;
const GRID = 'display: grid; grid-template-columns: repeat(5, 1fr); gap: .2rem; margin-top: .3rem';

class CircuitBreakerViz extends Viz {
  heading = 'A circuit breaker between two services';
  intro = 'Set Reviews to Slow, then press Send 20. Watch the ten threads. Or press Step to follow one event at a time.';
  settings = { dep: 'healthy', breaker: true, timeout: 5000, retry: 'none' };

  controls() {
    const pick = (label, key, options, apply) => this.choice(label, options, this.settings[key], v => { this.settings[key] = v; this.act(() => apply(v)); });
    const note = h('p', { class: 'viz-label', style: 'flex: 1 1 100%; margin: 0' });
    note.textContent = `Example figures. The breaker opens when at least ${MINIMUM} calls are in its window of ${WINDOW} and ${THRESHOLD}% or more failed. It stays open ${secs(WAIT)}, then allows ${TRIALS} trial calls. A retry budget allows one retry for every ${COST / EARN} requests.`;
    return [
      pick('Reviews', 'dep', [['healthy', 'Healthy'], ['slow', 'Slow'], ['down', 'Down']], v => this.sim.setDep(v)),
      pick('Breaker', 'breaker', [[true, 'On'], [false, 'Off']], v => this.sim.setBreaker(v)),
      pick('Timeout', 'timeout', [[1000, '1 s'], [5000, '5 s']], v => this.sim.setTimeout(v)),
      pick('Retries', 'retry', [['none', 'None'], ['retry', '2'], ['budget', '2, budget']], v => this.sim.setRetry(v)),
      note,
    ];
  }

  nodes() {
    const button = (text, label, run) => h('button', { type: 'button', class: 'viz-btn', 'aria-label': label, onclick: () => this.act(run) }, text);
    const line = () => h('span', { class: 'viz-label' });
    const cells = n => Array.from({ length: n }, () => h('span', { 'aria-hidden': 'true' }));
    const card = (name, ...rest) => {
      const title = h('p', { class: 'viz-name' }, name), big = h('strong', {});
      return { title, big, box: h('div', { class: 'viz-node' }, title, big, ...rest) };
    };
    const threads = cells(THREADS), slots = cells(WINDOW);
    const shop = { held: line(), tally: line(), threads };
    Object.assign(shop, card('Shop service', h('div', { style: GRID }, threads), shop.held, shop.tally,
      h('div', { class: 'viz-buttons', style: 'flex-wrap: wrap' },
        button('Send 20', 'Send 20 requests, one every 0.4 seconds', () => this.sim.send(20)),
        button('Send 1', 'Send 1 request', () => this.sim.send(1)),
        button('Other page', 'Send 1 request that does not need Reviews', () => this.sim.other()))));
    const breaker = { slots, rate: line(), note: line() };
    Object.assign(breaker, card('Breaker', h('div', { style: GRID }, slots), breaker.rate, breaker.note));
    const dep = { calls: line(), budget: line() };
    Object.assign(dep, card('Reviews service', dep.calls, dep.budget));
    this.el = { shop, breaker, dep };
    return [shop, breaker, dep].map(c => h('div', { class: 'viz-column' }, c.box));
  }

  init() { this.sim = new CircuitBreaker(this.settings, (text, kind) => this.log(text, kind)); }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() { return this.sim.send(5); }

  render() {
    const { sim, el: { shop, breaker, dep } } = this;
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };

    set(shop.big, `${sim.threads.length} of ${THREADS} busy`);
    shop.threads.forEach((cell, i) => {
      const r = sim.threads[i];
      cell.setAttribute('style', square(!r ? 'transparent' : r.other ? 'var(--ok)' : 'var(--here)', r ? 'transparent' : 'var(--edge)'));
    });
    shop.box.dataset.state = sim.threads.length >= THREADS ? 'bad' : '';
    set(shop.held, `Thread time on Reviews: ${secs(sim.total)}`);
    set(shop.tally, `Reviews ${sim.full}, fallback ${sim.fallbacks}, errors ${sim.turnedAway}`);

    const state = !sim.breaker ? 'Off' : { closed: 'Closed', open: 'Open', half: 'Half-open' }[sim.state];
    set(breaker.big, state);
    const shown = !sim.breaker ? [] : sim.state === 'half' ? Array.from({ length: sim.passed }, () => true) : sim.window;
    breaker.slots.forEach((cell, i) => {
      const ok = shown[i], used = i < shown.length;
      const hidden = !sim.breaker || sim.state === 'half' && i >= TRIALS;
      cell.setAttribute('style', `${square(!used ? 'transparent' : ok ? 'var(--ok)' : 'var(--bad)', used ? 'transparent' : 'var(--edge)')}; visibility: ${hidden ? 'hidden' : 'visible'}`);
      set(cell, !used ? '' : ok ? '✓' : '✕');
    });
    set(breaker.rate, !sim.breaker ? 'Counts nothing'
      : sim.state === 'half' ? `Trials: ${sim.trials} of ${TRIALS} sent, ${sim.passed} ok`
      : sim.state === 'open' ? sim.short : `${sim.failures} of ${sim.window.length} failed (${sim.rate}%)`);
    set(breaker.note, !sim.breaker ? 'All calls pass'
      : sim.state === 'closed' ? (sim.window.length < MINIMUM ? `Needs ${MINIMUM} calls to judge` : 'Letting calls through')
      : sim.state === 'half' ? 'Testing Reviews'
      : sim.waitLeft ? `Refusing, ${secs(sim.waitLeft)} left` : 'Next call is a trial');
    breaker.box.dataset.state = !sim.breaker ? 'off' : sim.state === 'open' ? 'bad' : sim.state === 'half' ? 'here' : '';

    set(dep.big, { healthy: 'Healthy', slow: 'Slow', down: 'Down' }[sim.dep]);
    set(dep.calls, `${sim.calls} calls for ${sim.made} requests`);
    set(dep.budget, sim.retry === 'budget' ? `Retry budget: ${sim.budget / 10}` : '');
    dep.box.dataset.state = sim.dep === 'healthy' ? '' : 'bad';

    const at = { shop: shop.box, breaker: breaker.box, dep: dep.box };
    this.draw(
      [{ a: at.shop, b: at.breaker }, { a: at.breaker, b: at.dep, off: sim.breaker && sim.state === 'open' }],
      sim.flights.slice(-4).map(f => ({ a: at[f.from], b: at[f.to], t: Math.min(1, (sim.now - f.start) / FLIGHT), text: f.text, kind: f.kind })));
  }
}
define('circuit-breaker', CircuitBreakerViz);
