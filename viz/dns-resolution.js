// Two devices, one recursive resolver, and the three servers it may have to ask. Shows caching, TTLs running down,
// a changed record that is still answered with the old value, negative caching, and an authoritative server that fails.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

const OLD = '203.0.113.10', NEW = '198.51.100.20', API = '198.51.100.30';
export const DAYS2 = 172800;      // TTL of the two referrals, in seconds
export const NEGATIVE = 60;       // how long "no such name" may be remembered
export const FAILED = 5;          // how long the resolver remembers that a lookup failed
export const STALE = 30;          // TTL it puts on an expired answer it serves anyway
const NAMES = { www: 'www.example.com', api: 'api.example.com' };
const CLIENTS = { laptop: 'The laptop', phone: 'The phone' };
// ms: example time for each leg of the lookup. s: how long it takes on screen, which is not to scale.
const LEG = {
  ask: { ms: 5, s: 0.9 }, reply: { ms: 5, s: 0.9 }, root: { ms: 10, s: 0.8 }, rootBack: { ms: 10, s: 0.8 },
  tld: { ms: 15, s: 0.8 }, tldBack: { ms: 15, s: 0.8 }, auth: { ms: 30, s: 0.9 }, authBack: { ms: 30, s: 0.9 },
  silence: { ms: 2000, s: 1.8 },
};

export const span = s => (s >= 3600 ? `${Math.floor(s / 3600)} h` : s > 300 ? `${Math.ceil(s / 60)} min` : `${Math.ceil(s)} s`);
const shown = v => (v === null ? 'no such name' : v);

/** The simulation, with no drawing. ttl: seconds on the address records. stale: may the resolver serve expired answers. */
export class DnsResolution {
  constructor({ ttl = 60, stale = false } = {}, say = () => {}) {
    this.ttl = ttl;
    this.stale = stale;
    this.say = say;
    this.now = 0;       // seconds on the clock that the TTLs run against
    this.left = 0;      // seconds still to pass in a wait
    this.zone = { up: true, www: OLD, api: null };
    this.cache = {};    // the resolver's: name -> { value, expires, failed }
    this.known = { com: 0, zone: 0 };     // when each referral runs out
    this.clients = { laptop: { answer: null, state: '', cache: {} }, phone: { answer: null, state: '', cache: {} } };
    this.requests = [];
  }

  get busy() { return this.requests.length > 0 || this.left > 0; }
  waiting(client) { return this.requests.some(r => r.client === client); }
  fresh(entry) { return !!entry && entry.expires > this.now; }

  setTtl(ttl) {
    if (ttl === this.ttl) return;
    this.ttl = ttl;
    this.say(`From now on the authoritative server marks addresses with a TTL of ${span(ttl)}. Copies already cached keep the countdown they were given.`);
  }

  setStale(stale) {
    this.stale = stale;
    this.say(stale ? 'The resolver may now answer with an expired record if it cannot reach the authoritative server.' : 'The resolver now refuses to answer with expired records.');
  }

  move() {
    this.zone.www = this.zone.www === OLD ? NEW : OLD;
    this.say(`The owner changes www to ${this.zone.www}. Only the authoritative server knows. Every cached copy keeps the old address until its TTL runs out.`);
  }

  publish() {
    if (this.zone.api) return false;
    this.zone.api = API;
    this.say(`The owner creates api with address ${API}. A cache that was told there is no such name still believes it.`);
    return true;
  }

  toggle() {
    this.zone.up = !this.zone.up;
    if (this.zone.up) this.say('The authoritative server for example.com is running again.');
    else this.say('The authoritative server for example.com stops answering. Cached copies are unaffected.', 'bad');
  }

  /** client: 'laptop' or 'phone'. name: 'www' or 'api'. A device waits for its answer before it asks again. */
  lookup(client, name) {
    if (this.waiting(client) || this.left > 0) return false;
    const c = this.clients[client], own = c.cache[name];
    if (this.fresh(own)) {
      this.say(`${CLIENTS[client]} finds ${NAMES[name]} in its own cache (${span(own.expires - this.now)} left). No message leaves the device.`);
      this.deliver({ client, name, ms: 0 }, own.value);
      return true;
    }
    c.state = 'asking';
    this.requests.push({ client, name, stage: 'ask', p: 0, ms: 0 });
    this.say(`${CLIENTS[client]} has no fresh copy of ${NAMES[name]}, so its stub resolver asks the recursive resolver.`);
    return true;
  }

  /** Lets time pass, so that TTLs run down. */
  wait(seconds) {
    if (this.busy) return false;
    this.left = this.total = seconds;
    this.say(`Time passes: ${span(seconds)}.`);
    return true;
  }

  tick(dt) {
    let hit = false;
    if (this.left > 0) {
      const step = Math.min(this.left, this.total * dt / 1.5);
      this.now += step;
      this.left -= step;
      if (this.left < 1e-6) { this.left = 0; this.now = Math.round(this.now); this.expire(); hit = true; }
    }
    for (const r of [...this.requests]) {
      const { ms, s } = LEG[r.stage];
      r.p += dt / s;
      if (r.p < 1) continue;
      r.ms += ms;
      this[r.stage](r);
      hit = true;
    }
    return hit;
  }

  expire() {
    const gone = [];
    const check = (cache, who) => {
      for (const [name, e] of Object.entries(cache)) {
        if (this.fresh(e) || e.seen) continue;
        e.seen = true;
        if (!e.failed) gone.push(`${who} copy of ${name}`);
      }
    };
    check(this.cache, 'the resolver’s');
    for (const [id, c] of Object.entries(this.clients)) check(c.cache, `the ${id}’s`);
    this.say(gone.length ? `The clock has moved on. Expired: ${gone.join(', ')}.` : 'The clock has moved on. Nothing expired.');
  }

  go(r, stage) { r.stage = stage; r.p = 0; }
  answer(r, value, expires) { r.value = value; r.expires = expires; this.go(r, 'reply'); }

  // What happens when each leg arrives.
  ask(r) {
    const e = this.cache[r.name];
    if (this.fresh(e)) {
      if (e.failed) {
        this.say(`The resolver tried ${NAMES[r.name]} moments ago and failed. It repeats that answer and asks nobody.`, 'bad');
        this.answer(r, undefined);
        return;
      }
      this.say(`The resolver has ${NAMES[r.name]} in its cache: ${shown(e.value)}, ${span(e.expires - this.now)} left.`);
      this.answer(r, e.value, e.expires);
    } else if (this.known.zone > this.now) {
      this.say('The resolver already knows which server is authoritative for example.com, and asks it directly.');
      this.go(r, 'auth');
    } else if (this.known.com > this.now) {
      this.say('The resolver knows the .com servers, and asks one of them.');
      this.go(r, 'tld');
    } else {
      this.say('The resolver knows nothing about this name, so it starts at the top and asks a root server.');
      this.go(r, 'root');
    }
  }

  root(r) {
    this.say('The root server does not know the address. It refers the resolver to the .com servers.');
    this.go(r, 'rootBack');
  }

  rootBack(r) {
    this.known.com = this.now + DAYS2;
    this.say('The resolver remembers where the .com servers are for 2 days, and asks one.');
    this.go(r, 'tld');
  }

  tld(r) {
    this.say('The .com server does not know the address either. It refers the resolver to the server for example.com.');
    this.go(r, 'tldBack');
  }

  tldBack(r) {
    this.known.zone = this.now + DAYS2;
    this.say('The resolver remembers that too, and asks the authoritative server.');
    this.go(r, 'auth');
  }

  auth(r) {
    if (!this.zone.up) {
      this.say('The question reaches a server that does not answer. The resolver waits, and tries again.', 'bad');
      this.go(r, 'silence');
      return;
    }
    r.found = this.zone[r.name];
    r.life = r.found === null ? NEGATIVE : this.ttl;
    this.say(r.found === null ? `The authoritative server replies: ${NAMES[r.name]} does not exist. That may be cached for ${span(r.life)}.` : `The authoritative server replies: ${r.found}, TTL ${span(r.life)}.`);
    this.go(r, 'authBack');
  }

  authBack(r) {
    this.cache[r.name] = { value: r.found, expires: this.now + r.life };
    this.say('The resolver caches the answer and passes it to the device.');
    this.answer(r, r.found, this.now + r.life);
  }

  silence(r) {
    const old = this.cache[r.name];
    if (this.stale && old && !old.failed && old.value !== null) {
      this.say(`The resolver gives up on the server, but still has the expired record. It serves ${old.value} with a TTL of ${span(STALE)}.`);
      old.expires = this.now + STALE;
      old.seen = false;
      this.answer(r, old.value, old.expires);
      return;
    }
    this.cache[r.name] = { failed: true, expires: this.now + FAILED };
    this.say(`The resolver gives up and reports a server failure. It remembers the failure for ${span(FAILED)}.`, 'bad');
    this.answer(r, undefined);
  }

  reply(r) {
    this.requests = this.requests.filter(x => x !== r);
    if (r.value !== undefined) this.clients[r.client].cache[r.name] = { value: r.value, expires: r.expires };
    this.deliver(r, r.value);
  }

  deliver({ client, name, ms }, value) {
    const c = this.clients[client], who = CLIENTS[client], after = ms ? ` after ${ms.toLocaleString('en')} ms` : ' at once';
    c.answer = { name, value };
    if (value === undefined) {
      c.state = 'bad';
      this.say(`${who} gets an error${after}. It has no address for ${NAMES[name]}.`, 'bad');
    } else if (value !== this.zone[name]) {
      c.state = 'bad';
      this.say(`${who} gets “${shown(value)}”${after}. That is out of date: the authoritative record now says ${shown(this.zone[name])}.`, 'bad');
    } else {
      c.state = value === null ? 'bad' : 'ok';
      this.say(value === null ? `${who} learns${after} that ${NAMES[name]} does not exist.` : `${who} has ${value} for ${NAMES[name]}${after}, and can now connect.`, value === null ? '' : 'ok');
    }
  }
}

const EXAMPLE = [
  ['lookup', 'laptop', 'www'], ['lookup', 'phone', 'www'], ['move'], ['lookup', 'phone', 'www'], ['wait', 30], ['wait', 30],
  ['lookup', 'laptop', 'www'], ['lookup', 'phone', 'api'], ['publish'], ['lookup', 'laptop', 'api'], ['wait', 30], ['wait', 30],
  ['lookup', 'laptop', 'api'], ['toggle'], ['wait', 300], ['lookup', 'phone', 'www'], ['toggle'], ['wait', 30], ['lookup', 'phone', 'www'],
];

class DnsResolutionViz extends Viz {
  heading = 'Looking up a name, and remembering the answer';
  intro = 'Press www on the laptop to look up www.example.com. Or press Step to follow one message at a time.';
  settings = { ttl: 60, stale: false };

  controls() {
    const button = (text, run) => h('button', { type: 'button', class: 'viz-btn', onclick: () => this.act(run) }, text);
    this.acts = {
      wait: button('Wait 30 s', () => this.sim.wait(30)),
      long: button('Wait 5 min', () => this.sim.wait(300)),
      move: button('Move www', () => this.sim.move()),
      publish: button('Create api', () => this.sim.publish()),
      toggle: button('Stop DNS server', () => this.sim.toggle()),
    };
    return [
      this.choice('TTL of addresses', [[60, '60 s'], [300, '5 min']], 60, v => { this.settings.ttl = v; this.act(() => this.sim.setTtl(v)); }),
      this.choice('Serve expired answers in a failure', [[false, 'No'], [true, 'Yes']], false, v => { this.settings.stale = v; this.act(() => this.sim.setStale(v)); }),
      h('div', { class: 'viz-buttons', style: 'flex: 1 0 100%; flex-wrap: wrap; margin: 0' }, Object.values(this.acts)),
    ];
  }

  nodes() {
    const card = (name, label, buttons = []) => {
      const note = h('span', { class: 'viz-label' }, label), value = h('strong', { style: 'font-size: 1rem; overflow-wrap: anywhere' });
      const lines = h('div', { style: 'display: grid; gap: .35rem; font-size: min(.8125rem, 3.4cqw); letter-spacing: -.01em; font-variant-numeric: tabular-nums' });
      const box = h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, name), note, value, lines, buttons.length > 0 && h('div', { class: 'viz-buttons' }, buttons));
      return { box, note, value, lines, buttons };
    };
    const client = (id, name) => card(name, 'Last answer', ['www', 'api'].map(n => h('button', {
      type: 'button', class: 'viz-btn', 'aria-label': `Look up ${NAMES[n]} from the ${id}`, onclick: () => this.act(() => this.sim.lookup(id, n)),
    }, n)));
    this.el = {
      laptop: client('laptop', 'Laptop'), phone: client('phone', 'Phone'), resolver: card('Recursive resolver', 'Cache'),
      root: card('Root server', 'Knows'), tld: card('.com server', 'Knows'), auth: card('Zone owner', 'Authoritative'),
    };
    const column = (...cards) => h('div', { class: 'viz-column' }, cards.map(c => c.box));
    return [column(this.el.laptop, this.el.phone), column(this.el.resolver), column(this.el.root, this.el.tld, this.el.auth)];
  }

  init() {
    this.sim = new DnsResolution(this.settings, (text, kind) => this.log(text, kind));
    this.example = 0;
  }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() {
    const [what, ...args] = EXAMPLE[this.example++ % EXAMPLE.length];
    // On a second run api already exists, so that step does nothing: go on to the next one.
    return this.sim[what](...args) !== false || this.next();
  }

  render() {
    const { sim, el } = this;
    const set = (node, text, state) => { if (node.value.textContent !== text) node.value.textContent = text; node.box.dataset.state = state; };
    // Cache entries, one pair of lines each. Rebuilt only when the text changes.
    const list = (node, rows) => {
      const key = rows.map(r => r.join(' ')).join('|');
      if (node.key === key) return;
      node.key = key;
      node.lines.replaceChildren(...rows.map(([what, when]) => h('div', {}, h('div', { style: 'overflow-wrap: anywhere' }, what), h('div', { style: 'color: var(--muted)' }, when))));
    };
    const entries = (cache, keepOld) => Object.entries(cache).flatMap(([name, e]) => {
      const what = `${name}: ${e.failed ? 'failed' : shown(e.value)}`;
      if (sim.fresh(e)) return [[what, `${span(e.expires - sim.now)} left`]];
      return keepOld && !e.failed && e.value !== null ? [[what, 'expired, kept']] : [];
    });
    const at = (...stages) => sim.requests.some(r => stages.includes(r.stage));

    for (const id of ['laptop', 'phone']) {
      const c = sim.clients[id], a = c.answer, node = el[id];
      set(node, !a ? 'Nothing yet' : a.value === undefined ? `${a.name}: error` : `${a.name}: ${shown(a.value)}`, c.state === 'bad' ? 'bad' : '');
      list(node, entries(c.cache, false));
      for (const b of node.buttons) b.setAttribute('aria-disabled', sim.waiting(id) || sim.left > 0);
    }
    const referrals = [];
    if (sim.known.com > sim.now) referrals.push(['.com servers', `${span(sim.known.com - sim.now)} left`]);
    if (sim.known.zone > sim.now) referrals.push(['server of example.com', `${span(sim.known.zone - sim.now)} left`]);
    const cached = [...entries(sim.cache, sim.stale), ...referrals];
    set(el.resolver, cached.length ? '' : 'Empty', sim.requests.length ? 'here' : '');
    list(el.resolver, cached);
    set(el.root, '', at('root', 'rootBack') ? 'here' : '');
    list(el.root, [['who runs each TLD', '']]);
    set(el.tld, '', at('tld', 'tldBack') ? 'here' : '');
    list(el.tld, [['who runs each .com name', '']]);
    set(el.auth, sim.zone.up ? '' : 'Not answering', !sim.zone.up ? 'bad' : at('auth', 'authBack') ? 'here' : '');
    list(el.auth, [[`www: ${sim.zone.www}`, ''], [`api: ${sim.zone.api ?? 'none'}`, '']]);

    this.acts.toggle.textContent = sim.zone.up ? 'Stop DNS server' : 'Start DNS server';
    this.acts.publish.setAttribute('aria-disabled', !!sim.zone.api);
    for (const b of [this.acts.wait, this.acts.long]) b.setAttribute('aria-disabled', sim.busy);

    const R = el.resolver.box;
    const wires = [el.laptop, el.phone].map(c => ({ a: c.box, b: R }))
      .concat([el.root, el.tld, el.auth].map(s => ({ a: R, b: s.box, off: s === el.auth && !sim.zone.up })));
    const messages = sim.requests.map(r => {
      const c = el[r.client].box;
      const answer = r.value === undefined ? 'Error' : r.value === null ? 'No name' : r.value;
      const m = {
        ask: { a: c, b: R, text: `${r.name}?`, kind: 'ask' },
        root: { a: R, b: el.root.box, text: `${r.name}?`, kind: 'ask' },
        rootBack: { a: el.root.box, b: R, text: 'Ask .com', kind: 'answer' },
        tld: { a: R, b: el.tld.box, text: `${r.name}?`, kind: 'ask' },
        tldBack: { a: el.tld.box, b: R, text: 'Referral', kind: 'answer' },
        auth: { a: R, b: el.auth.box, text: `${r.name}?`, kind: 'ask' },
        authBack: { a: el.auth.box, b: R, text: r.found === null ? 'No name' : r.found, kind: 'answer' },
        reply: { a: R, b: c, text: answer, kind: r.value === undefined ? 'bad' : 'answer' },
      }[r.stage];
      return m && { ...m, t: r.p };
    }).filter(Boolean);
    this.draw(wires, messages);
  }
}
define('dns-resolution', DnsResolutionViz);
