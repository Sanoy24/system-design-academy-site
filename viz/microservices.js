// The orders service calls a stock service whose instances come and go. A registry holds their addresses under a
// lease, and whoever chooses an instance (orders itself, or a proxy) works from a cached copy of that list.
// One step is one second. Times are examples.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const BEAT = 2;  // seconds between heartbeats
export const NAMES = ['stock-1', 'stock-2', 'stock-3', 'stock-4'];
const TRIES = 2;        // the first try and at most one retry
const list = names => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
// To start a sentence with the holder of the list. The service name orders stays in lower case.
const cap = holder => (holder === 'orders' ? holder : 'The proxy');
const running = i => i.state === 'up' || i.state === 'stopping';

/** The simulation, with no drawing. mode: 'client' or 'server'. say(text, kind) receives the story. */
export class Discovery {
  constructor({ mode = 'client', retry = false, lease = 4, refresh = 5 } = {}, say = () => {}) {
    Object.assign(this, { mode, retry, lease, refresh, say });
    this.now = 0;
    this.registryUp = true;
    this.proxyUp = true;
    this.deaf = false;   // the outage of the registry has been reported
    this.instances = NAMES.map((name, i) => ({ name, state: i < 3 ? 'up' : 'off', life: 1, beatAt: BEAT, answered: 0 }));
    this.registry = new Map(NAMES.slice(0, 3).map(n => [n, lease])); // name -> the second its lease ends
    this.cache = NAMES.slice(0, 3);   // the list held by orders, or by the proxy
    this.loaded = true;               // false until a new holder has received a list
    this.nextRefresh = refresh;
    this.calls = [];                  // tries on their way
    this.made = 0;
    this.answered = 0;
    this.failed = 0;
    this.cursor = '';
    this.moves = [];                  // what the last step sent, for the drawing
  }

  get holder() { return this.mode === 'client' ? 'orders' : 'the proxy'; }
  get holderUp() { return this.mode === 'client' || this.proxyUp; }
  instance(name) { return this.instances.find(i => i.name === name); }

  /** The tries that an instance has accepted and can still answer. */
  working(i) { return running(i) ? this.calls.filter(c => !c.why && c.name === i.name && c.life === i.life) : []; }

  listed() { return [...this.registry.keys()].sort(); }

  // ---- what the learner does ----
  crash(k) {
    const i = this.instances[k];
    if (!running(i)) return;
    const lost = this.working(i).map(c => c.n);
    i.state = 'crashed';
    const parts = [`${i.name} crashes and tells nobody.`];
    if (lost.length) parts.push(`It was working on call ${list(lost)}, which will get no answer.`);
    if (this.registry.has(i.name)) parts.push(`The registry keeps its entry until the lease ends, in ${this.registry.get(i.name) - this.now} s.`);
    if (this.cache.includes(i.name)) parts.push(`${cap(this.holder)} still has its address.`);
    this.say(parts.join(' '), 'bad');
  }

  stop(k) {
    const i = this.instances[k];
    if (i.state !== 'up') return;
    const busy = this.working(i).map(c => c.n);
    const parts = [`${i.name} starts a clean shutdown.`];
    if (!this.registryUp) parts.push('It cannot tell the registry, which is down.');
    else if (this.registry.delete(i.name)) parts.push('First it removes its own entry from the registry.');
    else parts.push('It has no entry in the registry to remove.');
    i.state = busy.length ? 'stopping' : 'off';
    parts.push(busy.length ? `It takes no new call, and finishes call ${list(busy)} before it exits.` : 'It has no call to finish, so it exits.');
    if (this.cache.includes(i.name)) parts.push(`${cap(this.holder)} still has its address until the next refresh.`);
    this.say(parts.join(' '));
  }

  start(k) {
    const i = this.instances[k];
    if (running(i)) return;
    i.state = 'up';
    i.life++;
    i.answered = 0;
    i.beatAt = this.now + 1;
    const parts = [`${i.name} starts.`, this.registryUp ? 'It will register at the next step.' : 'It cannot register while the registry is down.'];
    if (this.registry.has(i.name)) parts.push('The registry still has its old entry.');
    parts.push(this.cache.includes(i.name) ? `${cap(this.holder)} still has this address, so calls can reach it already.` : `${cap(this.holder)} does not have its address, so it gets no calls yet.`);
    this.say(parts.join(' '));
  }

  toggleRegistry() {
    this.registryUp = !this.registryUp;
    this.deaf = false;
    if (!this.registryUp) {
      this.registry.clear();
      this.say(`The registry goes down. It held its list in memory only, so the list is lost. ${this.holderUp ? `${cap(this.holder)} keeps its own copy.` : ''}`.trim(), 'bad');
      return;
    }
    for (const i of this.instances) if (i.state === 'up') i.beatAt = this.now + 1;
    this.say('The registry starts again with an empty list. Each instance that shows Running will register again at the next step.');
  }

  toggleProxy() {
    this.proxyUp = !this.proxyUp;
    if (this.mode !== 'server') return;
    this.moves = [];
    if (!this.proxyUp) {
      const lost = this.calls.filter(c => !c.why && c.via === 'server');
      for (const c of lost) c.why = 'proxy';
      this.cache = [];
      this.say(`The proxy goes down, and its copy of the list goes with it.${lost.length ? ` Call ${list(lost.map(c => c.n))} was passing through it and is cut off.` : ''} orders knows no other address.`, 'bad');
      return;
    }
    this.load('The proxy starts again');
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.moves = [];
    const how = mode === 'client' ? 'Client-side discovery: orders now holds the list and picks an instance' : 'Server-side discovery: orders now calls one fixed address, the proxy, which holds the list and picks';
    if (!this.holderUp) {
      this.cache = [];
      this.say(`${how}. The proxy is down.`, 'bad');
      return;
    }
    this.load(how);
  }

  /** A new holder of the list asks the registry for it at once. */
  load(why) {
    this.cache = this.registryUp ? this.listed() : [];
    this.loaded = this.cache.length > 0;
    this.nextRefresh = this.now + (this.loaded ? this.refresh : 1);
    const got = this.loaded ? `It gets ${list(this.cache)} from the registry.`
      : `It has no address yet, because the registry ${this.registryUp ? 'has an empty list' : 'is down'}. It asks again every second.`;
    this.say(`${why}. ${got}`, this.loaded ? '' : 'bad');
  }

  setRetry(on) {
    this.retry = on;
    this.say(on ? 'Retry is on: after a failed try, one more try goes to another instance.' : 'Retry is off: a failed try is a failed call.');
  }

  setLease(s) {
    this.lease = s;
    this.say(`The lease is now ${s} s. Each entry gets the new time at its next heartbeat or registration.`);
  }

  setRefresh(s) {
    this.refresh = s;
    if (this.loaded) this.nextRefresh = Math.min(this.nextRefresh, this.now + s);
    this.say(`The list is now refreshed every ${s} s.`);
  }

  // ---- one second ----
  step() {
    this.now++;
    this.moves = [];
    const notes = [];
    let bad = false, ok = false;
    const fail = text => { bad = true; notes.push(text); };

    this.beats(notes);
    if (this.holderUp && this.now >= this.nextRefresh) this.pull(notes);

    for (const c of [...this.calls]) {
      this.calls.splice(this.calls.indexOf(c), 1);
      const i = this.instance(c.name);
      if (!c.why && running(i) && i.life === c.life) {
        i.answered++;
        this.answered++;
        ok = true;
        const took = this.now - c.start;
        this.moves.push({ type: 'ok', name: c.name, via: c.via, n: c.n });
        notes.push(`${c.name} answers call ${c.n} after ${took} s${took > 1 ? ', longer than usual because of the retry' : ''}.`);
        continue;
      }
      this.moves.push({ type: 'fail', name: c.name, via: c.via, n: c.n, proxy: c.why === 'proxy' });
      const reason = {
        proxy: 'the proxy stopped while the call passed through it',
        crashed: `${c.name} had crashed, so no answer came within 1 s`,
        off: `${c.name} had stopped, so it refused the connection`,
        stopping: `${c.name} was shutting down and took no new call`,
        '': `${c.name} crashed while working on it`,
      }[c.why];
      const why = `Call ${c.n} to ${c.name}: ${reason}.`;
      const other = this.retry && c.tries < TRIES && this.holderUp ? this.pick(c.tried) : null;
      if (other) {
        notes.push(`${why} ${cap(this.holder)} retries on ${other}.`);
        this.send(c.n, other, c.start, c.tries + 1, [...c.tried, other]);
        continue;
      }
      this.failed++;
      const no = !this.retry ? 'Retry is off' : c.tries >= TRIES ? 'The one retry is used up' : !this.holderUp ? 'The proxy is down, so a retry has nowhere to go' : 'There is no other address to try';
      fail(`${why} ${no}: orders gets an error.`);
    }

    for (const i of this.instances) {
      if (i.state !== 'stopping' || this.working(i).length) continue;
      i.state = 'off';
      notes.push(`${i.name} has no call left and exits.`);
    }

    const n = ++this.made;
    if (!this.holderUp) {
      this.failed++;
      this.moves.push({ type: 'refused', via: 'server', n });
      fail(`orders sends call ${n} to the proxy, which is down. It fails at once: a retry would go to the same address.`);
    } else {
      const name = this.pick([]);
      if (!name) {
        this.failed++;
        fail(`${cap(this.holder)} has no address for stock, so call ${n} fails at once.`);
      } else {
        this.send(n, name, this.now, 1, [name]);
        notes.push(this.mode === 'client' ? `orders sends call ${n} to ${name}.` : `orders sends call ${n} to the proxy, which passes it to ${name}.`);
      }
    }
    this.say(`Second ${this.now}. ${notes.join(' ')}`, bad ? 'bad' : ok ? 'ok' : '');
  }

  /** Heartbeats and registrations arrive, then the registry drops every lease that has ended. */
  beats(notes) {
    const joined = [], back = [];
    for (const i of this.instances) {
      if (i.state !== 'up' || this.now < i.beatAt) continue;
      if (!this.registryUp) {
        i.beatAt = this.now + 1;
        if (!this.deaf) notes.push('Heartbeats get no answer, because the registry is down.');
        this.deaf = true;
        continue;
      }
      if (!this.registry.has(i.name)) joined.push(i.name);
      else if (i.fresh !== i.life && i.life > 1) back.push(i.name);
      i.fresh = i.life;
      this.registry.set(i.name, this.now + this.lease);
      i.beatAt = this.now + BEAT;
    }
    if (joined.length) notes.push(`${list(joined)} ${joined.length > 1 ? 'register' : 'registers'}.`);
    if (back.length) notes.push(`${list(back)} ${back.length > 1 ? 'register' : 'registers'} again and ${back.length > 1 ? 'renew' : 'renews'} the old entry.`);
    const ended = this.listed().filter(n => this.registry.get(n) <= this.now);
    for (const name of ended) this.registry.delete(name);
    if (ended.length) notes.push(`The lease of ${list(ended)} ends, so the registry removes ${ended.length > 1 ? 'those entries' : 'it'}.`);
  }

  /** The holder asks the registry for the list. */
  pull(notes) {
    if (!this.registryUp) {
      this.nextRefresh = this.now + (this.loaded ? this.refresh : 1);
      if (this.loaded) notes.push(`${cap(this.holder)} cannot refresh, because the registry is down. ${this.cache.length ? 'It keeps its old copy.' : 'Its copy stays empty.'}`);
      return;
    }
    const fresh = this.listed();
    const gone = this.cache.filter(n => !fresh.includes(n)), added = fresh.filter(n => !this.cache.includes(n));
    this.cache = fresh;
    this.loaded ||= fresh.length > 0;
    this.nextRefresh = this.now + (this.loaded ? this.refresh : 1);
    const changes = [gone.length && `drops ${list(gone)}`, added.length && `adds ${list(added)}`].filter(Boolean);
    if (changes.length) notes.push(`${cap(this.holder)} refreshes its copy: it ${changes.join(' and ')}.`);
  }

  /** Round robin over the cached list, leaving out the addresses already tried. */
  pick(tried) {
    const names = this.cache.filter(n => !tried.includes(n));
    const name = names.find(n => n > this.cursor) ?? names[0] ?? null;
    if (name) this.cursor = name;
    return name;
  }

  send(n, name, start, tries, tried) {
    const i = this.instance(name);
    this.calls.push({ n, name, start, tries, tried, life: i.life, sent: this.now, via: this.mode, why: i.state === 'up' ? '' : i.state });
    this.moves.push({ type: 'call', name, via: this.mode, n });
  }
}

const MOVE = 1.1; // seconds the messages of one step are drawn moving

function merge(messages) {
  const out = [];
  for (const m of messages) {
    const same = out.find(o => (o.a === m.a && o.b === m.b) || (o.a === m.b && o.b === m.a));
    if (!same) out.push({ ...m });
    else { same.text += `, ${m.text}`; if (m.kind === 'bad') same.kind = 'bad'; }
  }
  return out;
}

class DiscoveryViz extends Viz {
  heading = 'Finding an instance that is still there';
  intro = 'Press Step to move one second. Then press Crash on stock-2, keep stepping, and compare the two lists.';
  settings = { mode: 'client', retry: false, lease: 4, refresh: 5 };

  controls() {
    const pick = (label, key, options, method) => this.choice(label, options, this.settings[key], v => {
      this.settings[key] = v;
      this.act(() => this.sim[method](v));
    });
    return [
      pick('Discovery', 'mode', [['client', 'Client-side'], ['server', 'Server-side']], 'setMode'),
      pick('Retry', 'retry', [[false, 'Off'], [true, 'On']], 'setRetry'),
      pick('Lease time', 'lease', [[4, '4 s'], [10, '10 s']], 'setLease'),
      pick('Refresh every', 'refresh', [[2, '2 s'], [5, '5 s']], 'setRefresh'),
    ];
  }

  nodes() {
    const cell = (tag, text, attrs) => h(tag, { style: 'padding: .2rem .5rem; text-align: left; border-top: 1px solid var(--line); vertical-align: top', ...attrs }, text);
    const copyHead = cell('th', '', { scope: 'col' });
    const rows = NAMES.map(name => {
      const cells = [cell('th', name, { scope: 'row' }), cell('td', ''), cell('td', '')];
      return { tr: h('tr', {}, cells), cells };
    });
    const table = h('table', { style: 'width: 100%; border-collapse: collapse; font-size: .875rem; font-variant-numeric: tabular-nums' },
      h('thead', {}, h('tr', {}, cell('th', 'Instance', { scope: 'col' }), cell('th', 'Registry: lease left', { scope: 'col' }), copyHead)),
      h('tbody', {}, rows.map(r => r.tr)));
    const lists = h('div', { style: 'grid-column: 1 / -1; align-self: start; position: relative' }, table,
      h('p', { class: 'viz-label', style: 'margin-bottom: .75rem' }, `One step is 1 s. orders makes one call each step, and one try takes 1 s. The call only reads a stock count, so it is safe to repeat. Running instances send a heartbeat every ${BEAT} s. Times are examples.`));

    const button = run => h('button', { type: 'button', class: 'viz-btn', onclick: e => { if (e.currentTarget.getAttribute('aria-disabled') !== 'true') this.act(run); } });
    const card = (name, ...buttons) => {
      const big = h('strong', {}), notes = [h('span', { class: 'viz-label' }), h('span', { class: 'viz-label' })];
      const box = h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, name), big, notes, buttons.length > 0 && h('div', { class: 'viz-buttons', style: 'flex-direction: column' }, buttons));
      return { box, big, notes, buttons };
    };
    this.el = {
      copyHead, rows,
      orders: card('orders'),
      registry: card('Registry', button(() => this.sim.toggleRegistry())),
      proxy: card('Proxy', button(() => this.sim.toggleProxy())),
      stock: NAMES.map((name, k) => card(name, button(() => this.sim.crash(k)),
        button(() => (running(this.sim.instances[k]) ? this.sim.stop(k) : this.sim.start(k))))),
    };
    // Low cards, with the two buttons side by side: four tall ones would bend the wires through each other.
    for (const c of this.el.stock) {
      c.box.style.padding = '.5rem';
      c.notes[0].style.marginTop = '0';
      c.notes[1].remove();
      c.box.lastChild.style.cssText = 'display: grid; grid-template-columns: 1fr 1fr; margin-top: .25rem';
      c.big.style.fontSize = '1.0625rem';
      for (const b of c.buttons) b.style.cssText = 'min-width: 0; min-height: 2.25rem; padding-inline: .2rem';
    }
    this.el.proxy.box.style.marginTop = '1.5rem'; // level with the middle of the instances, for flatter wires
    this.el.group = h('div', { class: 'viz-column', style: 'grid-auto-flow: row; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); gap: .5rem' }, this.el.stock.map(c => c.box));
    return [lists,
      h('div', { class: 'viz-column' }, this.el.orders.box, this.el.registry.box),
      h('div', { class: 'viz-column' }, this.el.proxy.box),
      this.el.group];
  }

  init() {
    this.sim = new Discovery(this.settings, (text, kind) => this.log(text, kind));
    this.p = 1;
  }
  tick(dt) {
    if (this.p >= 1) return false;
    this.p = Math.min(1, this.p + dt / MOVE);
    return this.p >= 1;
  }
  get busy() { return this.p < 1; }
  next() { this.sim.step(); this.p = 0; return true; }

  // One press is always one second, shown at once, with its messages moving afterwards.
  step() {
    this.setMode(null);
    this.next();
    this.setMode('finish');
    this.render();
  }

  render() {
    const { sim, el } = this, server = sim.mode === 'server';
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const enable = (b, on) => b.setAttribute('aria-disabled', !on);
    const holderCard = server ? el.proxy : el.orders;

    set(el.copyHead, server ? "Proxy's copy" : "orders' copy");
    el.rows.forEach((row, k) => {
      const i = sim.instances[k], end = sim.registry.get(i.name), has = sim.cache.includes(i.name);
      const differs = sim.registryUp && sim.holderUp && has !== (end !== undefined);
      set(row.cells[1], !sim.registryUp ? 'registry down' : end === undefined ? 'not listed' : `listed, ${end - sim.now} s`);
      set(row.cells[2], !sim.holderUp ? 'proxy down' : `${has ? 'has address' : 'no address'}${differs ? ' (differs)' : ''}`);
      row.tr.style.background = differs ? 'var(--tint)' : '';
      row.cells[2].style.color = differs ? 'var(--here)' : has ? 'var(--strong)' : 'var(--muted)';
      row.cells[1].style.color = end === undefined ? 'var(--muted)' : 'var(--strong)';
    });

    const refresh = sim.holderUp ? `Refresh in ${Math.max(1, sim.nextRefresh - sim.now)} s` : 'No list';
    set(el.orders.big, `${sim.answered} answered`);
    set(el.orders.notes[0], `${sim.failed} failed`);
    el.orders.notes[0].style.color = sim.failed ? 'var(--bad)' : '';
    set(el.orders.notes[1], server ? 'Calls the proxy' : refresh);

    set(el.registry.big, sim.registryUp ? 'Up' : 'Down');
    set(el.registry.notes[0], sim.registryUp ? `${sim.registry.size} listed` : 'List lost');
    set(el.registry.buttons[0], sim.registryUp ? 'Stop registry' : 'Start registry');
    el.registry.box.dataset.state = sim.registryUp ? '' : 'bad';

    el.proxy.box.hidden = !server;
    set(el.proxy.big, sim.proxyUp ? 'Up' : 'Down');
    set(el.proxy.notes[0], refresh);
    set(el.proxy.buttons[0], sim.proxyUp ? 'Stop proxy' : 'Start proxy');
    el.proxy.box.dataset.state = sim.proxyUp ? '' : 'bad';

    el.stock.forEach((node, k) => {
      const i = sim.instances[k], work = sim.working(i).map(c => c.n), on = running(i);
      set(node.big, { up: 'Running', stopping: 'Stopping', off: 'Off', crashed: 'Crashed' }[i.state]);
      set(node.notes[0], work.length ? `Has call ${work.join(', ')}` : `${i.answered} answered`);
      node.box.dataset.state = i.state === 'crashed' ? 'bad' : i.state === 'off' ? 'off' : work.length ? 'here' : '';
      const [crash, other] = node.buttons;
      set(crash, 'Crash');
      enable(crash, on);
      crash.setAttribute('aria-label', `Crash ${i.name}`);
      set(other, on ? 'Stop' : 'Start');
      enable(other, i.state !== 'stopping');
      other.setAttribute('aria-label', `${other.textContent} ${i.name}`);
    });

    const orders = el.orders.box, proxy = el.proxy.box, registry = el.registry.box, group = el.group;
    const holder = holderCard.box;
    // Side by side, each instance has its own wire. Stacked, they share one, so that no line runs behind a card.
    const mid = el.proxy.box.parentElement;
    const across = group.offsetLeft >= mid.offsetLeft + mid.offsetWidth;
    const target = name => (across ? el.stock[NAMES.indexOf(name)].box : group);
    const wires = [
      { a: holder, b: registry, off: !sim.registryUp || !sim.holderUp },
      ...(server ? [{ a: orders, b: proxy, off: !sim.proxyUp }] : []),
      ...(across
        ? sim.instances.map(i => ({ a: holder, b: target(i.name), off: !sim.cache.includes(i.name) }))
        : [{ a: holder, b: group, off: !sim.cache.length }]),
    ];
    const direct = []; // wires for answers to calls that were sent before orders moved behind the proxy
    const messages = this.p >= 1 ? [] : sim.moves.flatMap(m => {
      const t = this.p, out = m.type === 'call' || m.type === 'refused';
      const viaProxy = m.via === 'server' && server;
      const text = out ? `Call ${m.n}` : m.type === 'ok' ? `ok ${m.n}` : `fail ${m.n}`;
      const kind = m.type === 'ok' ? 'answer' : m.type === 'call' ? 'ask' : 'bad';
      if (m.type === 'refused') return [{ a: orders, b: proxy, t, text, kind }];
      if (m.proxy && server) return [{ a: proxy, b: orders, t, text, kind }];
      const far = target(m.name);
      if (!viaProxy && server) direct.push({ a: orders, b: far });
      if (!viaProxy) return [out ? { a: orders, b: far, t, text, kind } : { a: far, b: orders, t, text, kind }];
      const first = t < 0.5, u = first ? t * 2 : t * 2 - 1;
      if (out) return [first ? { a: orders, b: proxy, t: u, text, kind } : { a: proxy, b: far, t: u, text, kind }];
      return [first ? { a: far, b: proxy, t: u, text, kind } : { a: proxy, b: orders, t: u, text, kind }];
    });
    // With reduced motion nothing moves, so messages that share a wire become one label.
    this.draw([...wires, ...direct], this.still?.matches ? merge(messages) : messages);
  }
}
define('microservices', DiscoveryViz);
