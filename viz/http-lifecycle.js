// One HTTPS exchange, from the DNS lookup to the last response, with the time adding up from the round-trip time.
// Shows what a reused connection saves, where HTTP/1.1, HTTP/2 and HTTP/3 differ, and three kinds of trouble.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

// Example times in milliseconds. DNS is the trip to a resolver that already has the answer, so it does not
// depend on the distance to the server. Sending time (bandwidth) is left out.
export const DNS = 20, WORK = 50, TIMEOUT = 2000;
const fmt = ms => `${ms.toLocaleString('en')} ms`;

/** The simulation, with no drawing. say(text, kind) receives the story. */
export class HttpLifecycle {
  constructor({ connection = 'new', version = '2', rtt = 80, requests = 1, trouble = 'none' } = {}, say = () => {}) {
    Object.assign(this, { connection, version, rtt, requests, trouble, say });
    this.steps = this.plan();
    this.i = 0;
    this.p = 0;
    this.elapsed = 0;
    this.running = false;
    this.done = false;
  }

  get busy() { return this.running; }
  get step() { return this.steps[this.i]; }
  /** The time the whole exchange takes. */
  get total() { return this.steps.at(-1).end; }

  /** The state after the steps finished so far: the connection, and what became of each request. */
  get state() {
    let conn = this.connection === 'reused' ? 'encrypted' : 'none';
    const results = Array(this.requests).fill('');
    for (const s of this.steps.slice(0, this.done ? this.steps.length : this.i)) {
      conn = s.conn ?? conn;
      for (const [n, value] of s.results ?? []) results[n] = value;
    }
    return { conn, results };
  }

  /** Time spent in each phase by the steps finished so far: [name, ms], in order of first use. */
  get phases() {
    const out = new Map(this.steps.map(s => [s.phase, 0]));
    let before = 0;
    this.steps.forEach((s, i) => {
      if (this.done || i < this.i) out.set(s.phase, out.get(s.phase) + s.end - before);
      before = s.end;
    });
    return [...out];
  }

  /** The list of everything that will happen, each step with the time at which it ends. */
  plan() {
    const { rtt, requests: n, version, trouble } = this, half = rtt / 2;
    const h3 = version === '3', together = version !== '1.1' && n > 1;
    const steps = [];
    let t = 0;
    const add = (phase, ms, msgs, text, extra = {}) => { t += ms; steps.push({ phase, end: t, msgs, text, kind: '', s: 1, ...extra }); };
    const up = (text, kind = 'ask') => ({ from: 'browser', to: 'server', text, kind });
    const down = (text, kind = 'answer') => ({ from: 'server', to: 'browser', text, kind });

    if (this.connection === 'new') {
      add('DNS lookup', DNS / 2, [{ from: 'browser', to: 'resolver', text: 'A?', kind: 'ask' }], 'The resolver receives the question: what is the address of example.com?', { s: 0.6 });
      add('DNS lookup', DNS / 2, [{ from: 'resolver', to: 'browser', text: 'Address', kind: 'answer' }], 'The browser has the server\'s IP address. No packet has reached the server yet.', { s: 0.6 });
      if (h3) {
        add('QUIC + TLS handshake', half, [up('Hello')], 'The server receives the first QUIC packet. It carries the TLS hello, so transport and encryption are set up together.');
        add('QUIC + TLS handshake', half, [down('Hello + proof')], 'The browser checks the certificate. After one round trip the connection is open and encrypted.', { conn: 'encrypted' });
      } else {
        add('TCP handshake', half, [up('SYN')], 'The server receives the SYN, which asks to open a TCP connection.');
        add('TCP handshake', half, [down('SYN-ACK')], 'The browser receives the SYN-ACK. TCP is open after one round trip, but nothing is encrypted yet.', { conn: 'open' });
        add('TLS handshake', half, [up('ClientHello')], 'The server receives the TLS ClientHello, sent together with the last TCP acknowledgement.');
        add('TLS handshake', half, [down('Certificate')], 'The browser checks the certificate. TLS 1.3 took one more round trip, and the channel is now encrypted.', { conn: 'encrypted' });
      }
    }

    const lost = trouble === 'loss', hang = trouble === 'hang';
    const status = i => (trouble === 'error' && i === 0 ? '500' : '200');
    const answer = list => list.map(i => [i, status(i)]);
    const errorNote = 'Status 500 means the server failed. The connection is fine and the network did its job: this is an answer.';
    const resendText = 'The resent packet arrives.';
    const giveUp = (results, text) => add('Waiting until the timeout', TIMEOUT - t, [], text, { kind: 'bad', s: 1.8, results });

    // The batches of requests that travel together. HTTP/1.1 has one request at a time on a connection.
    const all = [...Array(n).keys()];
    const batches = together ? [all] : all.map(i => [i]);
    for (const batch of batches) {
      const first = batch[0] === 0, many = batch.length > 1;
      const name = many ? `requests 1 to ${n}` : n > 1 ? `request ${batch[0] + 1}` : 'the request';
      add('Requests travelling', half, [up(many ? `GET ×${n}` : 'GET')],
        many ? `The server receives ${name}, each on its own stream, all at once.` : `The server receives ${name}.`, { results: batch.map(i => [i, '…']) });

      if (first && hang) {
        const others = batch.slice(1);
        if (!others.length) {
          giveUp([[0, 'timeout'], ...all.slice(1).map(i => [i, 'not sent'])],
            `The client gives up after ${fmt(TIMEOUT)} and ${version === '1.1' ? 'closes the connection' : 'cancels the stream'}. It does not know whether the server did the work.${n > 1 ? ' The other requests were never sent: they were waiting behind the first.' : ''}`);
          return steps;
        }
        add('Server work', WORK, [], 'The server finishes the other requests. The work for request 1 is stuck.', { s: 0.8 });
        add('Responses travelling', half, [down(`200 ×${others.length}`)], 'The other responses arrive on their own streams. They do not wait for request 1.', { results: answer(others), kind: 'ok' });
        giveUp([[0, 'timeout']], `The client gives up on request 1 after ${fmt(TIMEOUT)} and cancels only that stream. It does not know whether the server did the work.`);
        return steps;
      }

      add('Server work', WORK, [], many ? 'The server works on the requests side by side.' : `The server does the work for ${name}.`, { s: 0.8 });

      const text = many ? `${n} responses` : status(batch[0]);
      const bad = batch.some(i => status(i) !== '200');
      const said = many ? `The responses to requests 1 to ${n} arrive.${bad ? ` ${errorNote} The other requests succeeded.` : ''}`
        : `The response to ${name} arrives with status ${status(batch[0])}.${bad ? ` ${errorNote}` : ''}`;
      const outcome = { results: answer(batch), kind: bad ? 'bad' : '' };

      if (!(first && lost)) {
        add('Responses travelling', half, [down(text, bad ? 'bad' : 'answer')], said, outcome);
        continue;
      }
      if (many && h3) {
        add('Responses travelling', half, [down(`${n - 1} complete`), down('1 has a gap', 'bad')],
          'The first packet of response 1 is lost. QUIC knows each stream apart, so the other responses are handed to the browser at once.', { results: answer(batch.slice(1)), kind: 'bad' });
        add('Waiting for a resend', rtt, [down('Resend')], `${resendText} Only response 1 was late.`, { results: answer([0]), kind: 'ok' });
      } else {
        add('Responses travelling', half, [down('Gap', 'bad')],
          many ? 'The first packet of response 1 is lost. The other responses arrive, but TCP hands bytes over in order, so it holds all of them back.'
            : `The first packet of the response to ${name} is lost. The packets after it arrive, but they cannot be used until the gap is filled.`, { kind: 'bad' });
        add('Waiting for a resend', rtt, [down('Resend')], `${resendText} ${said}`, outcome);
      }
    }
    return steps;
  }

  start() {
    this.i = 0;
    this.p = 0;
    this.elapsed = 0;
    this.done = false;
    this.running = true;
    this.say(this.connection === 'reused'
      ? 'A connection to example.com is already open and encrypted, so the browser can send at once.'
      : `The browser wants https://example.com/ and has no connection yet.${this.version === '3' ? ' It already knows that this server offers HTTP/3.' : ''}`, '');
    return true;
  }

  tick(dt) {
    if (!this.running) return false;
    const step = this.step, from = this.i ? this.steps[this.i - 1].end : 0;
    this.p = Math.min(1, this.p + dt / step.s);
    this.elapsed = Math.round(from + (step.end - from) * this.p);
    if (this.p < 1) return false;
    this.say(`${fmt(step.end)}: ${step.text}`, step.kind);
    if (this.i === this.steps.length - 1) this.finish();
    else { this.i++; this.p = 0; }
    return true;
  }

  finish() {
    this.running = false;
    this.done = true;
    const { results } = this.state;
    const failed = results.some(r => r !== '200');
    const parts = this.phases.filter(([, ms]) => ms).map(([name, ms]) => `${/^.[a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name} ${ms}`);
    this.say(`Finished after ${fmt(this.total)} (${parts.join(' + ')}).`, failed ? 'bad' : 'ok');
  }
}

const RESULT = { '': 'waiting', '…': 'sent', 200: '200 OK', 500: '500 error', timeout: 'timed out', 'not sent': 'not sent' };

class HttpLifecycleViz extends Viz {
  heading = 'The life of an HTTPS request';
  intro = 'Press Step to follow one request, or Play to watch it. Then change one setting and compare the totals.';
  settings = { connection: 'new', version: '2', rtt: 80, requests: 1, trouble: 'none' };

  controls() {
    const setup = (key, label, options) => this.choice(label, options, this.settings[key], v => { this.settings[key] = v; this.reset(); });
    return [
      setup('connection', 'Connection', [['new', 'New'], ['reused', 'Reused']]),
      setup('version', 'HTTP version', [['1.1', '1.1'], ['2', '2'], ['3', '3']]),
      setup('rtt', 'Round trip (ms)', [[20, '20'], [80, '80'], [200, '200']]),
      setup('requests', 'Requests', [[1, '1'], [3, '3']]),
      setup('trouble', 'Trouble', [['none', 'None'], ['error', 'Error'], ['hang', 'Hang'], ['loss', 'Loss']]),
    ];
  }

  nodes() {
    const card = name => {
      const value = h('strong', {}), note = h('span', { class: 'viz-label' });
      return { box: h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, name), value, note), value, note };
    };
    this.el = { resolver: card('DNS resolver'), browser: card('Browser'), server: card('Server') };
    this.el.requests = h('ul', { style: 'list-style: none; margin: .35rem 0 0; padding: 0; font-size: .875rem' });
    this.el.browser.box.append(this.el.requests);
    this.el.times = h('div', { style: 'grid-column: 1 / -1; display: grid; grid-template-columns: minmax(0, max-content) minmax(2rem, 1fr) max-content; gap: .2rem .75rem; align-items: center; margin-top: .5rem; font-size: .875rem; font-variant-numeric: tabular-nums' });
    const column = c => h('div', { class: 'viz-column' }, c.box);
    return [column(this.el.resolver), column(this.el.browser), column(this.el.server), this.el.times];
  }

  init() { this.sim = new HttpLifecycle(this.settings, (text, kind) => this.log(text, kind)); }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() { return this.sim.start(); }

  render() {
    const { sim, el } = this, { conn, results } = sim.state;
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const step = sim.busy ? sim.step : null;
    const late = results.includes('timeout'), failed = results.some(r => r === '500' || r === 'timeout');

    const closed = late && sim.version === '1.1';
    set(el.browser.value, `${sim.elapsed.toLocaleString('en')} ms`);
    set(el.browser.note, { none: 'No connection', open: 'TCP open, not encrypted', encrypted: sim.version === '3' ? 'QUIC, encrypted' : 'TCP + TLS, encrypted' }[closed ? 'none' : conn]);
    el.browser.box.dataset.state = failed ? 'bad' : '';
    el.requests.replaceChildren(...results.map((r, i) => h('li', { style: r === 'timeout' || r === '500' ? 'color: var(--bad)' : r === '200' ? 'color: var(--ok)' : 'color: var(--muted)' }, `Request ${i + 1}: ${RESULT[r]}`)));

    const asked = step?.phase === 'DNS lookup';
    set(el.resolver.value, sim.connection === 'reused' ? 'Not asked' : asked ? 'Asked' : 'Ready');
    set(el.resolver.note, `${DNS} ms there and back`);
    el.resolver.box.dataset.state = sim.connection === 'reused' ? 'off' : asked ? 'here' : '';

    const working = step?.phase === 'Server work';
    const stuck = sim.trouble === 'hang' && (late || step?.phase === 'Waiting until the timeout');
    set(el.server.value, stuck ? 'Stuck' : working ? 'Working' : 'Ready');
    set(el.server.note, `${WORK} ms of work a request`);
    el.server.box.dataset.state = stuck ? 'bad' : working ? 'here' : '';

    // The breakdown. A bar's width is its share of the whole exchange, so the bars add up to the total.
    const rows = sim.phases.flatMap(([name, ms]) => [
      h('span', {}, name),
      h('span', { 'aria-hidden': 'true', style: 'height: .5rem' },
        h('span', { style: `display: block; height: 100%; border-radius: 3px; width: ${ms / sim.total * 100}%; background: var(${name.startsWith('Waiting') ? '--bad' : '--link'})` })),
      h('span', { style: 'text-align: right' }, ms ? fmt(ms) : '–'),
    ]);
    const sum = sim.phases.reduce((a, [, ms]) => a + ms, 0);
    el.times.replaceChildren(...rows, h('strong', { style: 'font-size: inherit' }, 'Total of finished steps'), h('span'), h('strong', { style: 'font-size: inherit; text-align: right' }, fmt(sum)));

    const box = { resolver: el.resolver.box, browser: el.browser.box, server: el.server.box };
    const wires = [{ a: box.browser, b: box.resolver, off: sim.connection === 'reused' }, { a: box.browser, b: box.server, off: closed || conn === 'none' }];
    // Two labels on one wire travel a little apart.
    const messages = (step?.msgs ?? []).map((m, i, list) => ({ a: box[m.from], b: box[m.to], t: list.length > 1 ? Math.max(0, sim.p * 0.7 + i * 0.3) : sim.p, text: m.text, kind: m.kind }));
    this.draw(wires, messages);
  }
}
define('http-lifecycle', HttpLifecycleViz);
