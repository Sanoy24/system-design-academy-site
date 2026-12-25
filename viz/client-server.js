// Two clients, one or two servers, one like count. Shows a request and its response, and what it means to keep state
// in a server's memory or in a database.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

// ms: example time for each part of the trip. s: how long it takes on screen, which is not to scale.
const NET = { ms: 40, s: 1.2 }, WORK = { ms: 5, s: 0.7 }, HOP = { ms: 1, s: 0.9 }, WRITE = { ms: 4, s: 0.7 };
export const TIMEOUT = 1000;
const GIVE_UP = { ms: 0, s: 1.6 };
const likes = n => `${n} ${n === 1 ? 'like' : 'likes'}`;

/** The simulation, with no drawing. store: 'memory' or 'database'. say(text, kind) receives the story. */
export class ClientServer {
  constructor({ store = 'memory', servers = 1 } = {}, say = () => {}) {
    this.store = store;
    this.say = say;
    this.clients = { phone: { name: 'The phone', shown: null, failed: false }, laptop: { name: 'The laptop', shown: null, failed: false } };
    this.servers = [];
    this.disk = 0;
    this.requests = [];
    this.turn = 0;
    this.setServers(servers);
  }

  get busy() { return this.requests.length > 0; }
  waiting(client) { return this.requests.some(r => r.client === client); }

  setServers(n) {
    while (this.servers.length < n) this.servers.push({ name: `Server ${this.servers.length + 1}`, up: true, count: 0 });
    while (this.servers.length > n) this.stop(this.servers.pop());
  }

  stop(server) { server.up = false; server.count = 0; }

  toggle(i) {
    const s = this.servers[i];
    if (s.up) {
      this.stop(s);
      this.say(this.store === 'memory' ? `${s.name} loses power. The count was only in its memory, so that count is gone.` : `${s.name} loses power. The count is safe in the database.`, 'bad');
    } else {
      s.up = true;
      this.say(this.store === 'memory' ? `${s.name} starts again with empty memory. Its count is 0.` : `${s.name} starts again. It has nothing to recover, because the count is in the database.`);
    }
  }

  /** kind: 'like' or 'read'. Each client waits for its answer before it asks again. */
  send(client, kind) {
    if (this.waiting(client)) return false;
    const up = this.servers.filter(s => s.up);
    const pool = up.length ? up : this.servers; // with every server off, the request still leaves and gets no answer
    const server = pool[this.turn++ % pool.length];
    this.clients[client].failed = false;
    this.requests.push({ client, kind, server, ms: 0, stage: 'request', p: 0 });
    this.say(`${this.clients[client].name} sends a request to ${server.name}: ${kind === 'like' ? 'add a like' : 'read the count'}.`);
    return true;
  }

  static time = { request: NET, work: WORK, query: HOP, write: WRITE, result: HOP, response: NET, silence: GIVE_UP };

  tick(dt) {
    let hit = false;
    for (const r of [...this.requests]) {
      const { ms, s } = ClientServer.time[r.stage];
      // A server that lost power drops whatever it was working on.
      if (r.stage === 'work' && !r.server.up) { this.go(r, 'silence'); continue; }
      r.p += dt / s;
      if (r.p < 1) continue;
      r.ms += ms;
      this[r.stage](r);
      hit = true;
    }
    return hit;
  }

  go(r, stage) { r.stage = stage; r.p = 0; }

  // What happens at the end of each stage.
  request(r) {
    if (!r.server.up) { this.say(`${r.server.name} is off. Nobody receives the request, and nobody says so.`, 'bad'); this.go(r, 'silence'); return; }
    this.say(`${r.server.name} receives the request and runs its code.`);
    this.go(r, 'work');
  }

  work(r) {
    if (this.store === 'database') {
      this.say(`${r.server.name} does not keep the count. It asks the database to ${r.kind === 'like' ? 'add 1' : 'read it'}.`);
      this.go(r, 'query');
      return;
    }
    if (r.kind === 'like') r.server.count++;
    r.value = r.server.count;
    this.say(r.kind === 'like' ? `${r.server.name} adds 1 to the count in its memory, which is now ${r.value}, and sends a response.` : `${r.server.name} reads ${r.value} from its memory and sends a response.`);
    this.go(r, 'response');
  }

  query(r) {
    this.say('The database receives the query.');
    this.go(r, 'write');
  }

  write(r) {
    if (r.kind === 'like') this.disk++;
    r.value = this.disk;
    this.say(r.kind === 'like' ? `The database adds 1 and saves the count to disk: ${r.value}.` : `The database reads the count: ${r.value}.`);
    this.go(r, 'result');
  }

  result(r) {
    if (!r.server.up) { this.say(`The database answers, but ${r.server.name} is off, so the answer goes no further.`, 'bad'); this.go(r, 'silence'); return; }
    this.say(`${r.server.name} gets ${r.value} from the database and sends a response.`);
    this.go(r, 'response');
  }

  response(r) {
    const c = this.clients[r.client];
    c.shown = r.value;
    this.drop(r);
    const counts = this.servers.filter(s => s.up).map(s => s.count);
    const split = this.store === 'memory' && new Set(counts).size > 1;
    this.say(`${c.name} shows ${likes(r.value)} after ${r.ms} ms.${split ? ` The servers now hold different counts, ${counts.join(' and ')}, so the answer depends on which one replies.` : ''}`, split ? 'bad' : 'ok');
  }

  silence(r) {
    const c = this.clients[r.client];
    c.failed = true;
    this.drop(r);
    this.say(`${c.name} gives up after ${TIMEOUT.toLocaleString('en')} ms without an answer.${r.kind === 'like' ? ' It cannot tell whether the like was counted.' : ''}`, 'bad');
  }

  drop(r) { this.requests = this.requests.filter(x => x !== r); }
}

const STORES = [['memory', 'Server memory'], ['database', 'Database']];
const EXAMPLE = [['phone', 'like'], ['laptop', 'like'], ['phone', 'read'], ['laptop', 'like'], ['phone', 'like'], ['laptop', 'read'], ['phone', 'read']];

class ClientServerViz extends Viz {
  heading = 'One like count, shared by two clients';
  intro = 'Press Like on a client. Or press Step to follow a request one event at a time.';
  settings = { store: 'memory', servers: 1 };

  controls() {
    return [
      this.choice('Keep the count in', STORES, 'memory', v => { this.settings.store = v; this.reset(); }),
      this.choice('Servers', [[1, '1'], [2, '2']], 1, v => { this.settings.servers = v; this.act(() => this.sim.setServers(v)); }),
    ];
  }

  nodes() {
    const card = (name, label, buttons) => {
      const value = h('strong', {}), note = h('span', { class: 'viz-label' }, label), box = h('div', { class: 'viz-node' }, h('p', { class: 'viz-name' }, name), note, value, buttons.length > 0 && h('div', { class: 'viz-buttons' }, buttons));
      return { box, value, note, buttons };
    };
    const button = (text, label, run) => h('button', { type: 'button', class: 'viz-btn', 'aria-label': label, onclick: run }, text);
    const client = (id, name) => card(name, 'Shows', [
      button('Like', `Like, from the ${id}`, () => this.act(() => this.sim.send(id, 'like'))),
      button('Refresh', `Refresh the ${id}`, () => this.act(() => this.sim.send(id, 'read')))]);
    const server = i => card(`Server ${i + 1}`, '', [button('Turn off', '', () => this.act(() => this.sim.toggle(i)))]);
    this.el = { phone: client('phone', 'Phone'), laptop: client('laptop', 'Laptop'), servers: [server(0), server(1)], db: card('Database', '', []) };
    const column = (...cards) => h('div', { class: 'viz-column' }, cards.map(c => c.box));
    return [column(this.el.phone, this.el.laptop), column(...this.el.servers), column(this.el.db)];
  }

  init() {
    this.sim = new ClientServer(this.settings, (text, kind) => this.log(text, kind));
    this.example = 0;
  }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() { return this.sim.send(...EXAMPLE[this.example++ % EXAMPLE.length]); }

  render() {
    const { sim, el } = this, inDb = sim.store === 'database';
    const set = (node, value, state) => { if (node.value.textContent !== value) node.value.textContent = value; node.box.dataset.state = state; };
    const at = (server, ...stages) => sim.requests.some(r => r.server === server && stages.includes(r.stage));

    for (const id of ['phone', 'laptop']) {
      const c = sim.clients[id], waiting = sim.waiting(id);
      set(el[id], c.failed ? 'No answer' : c.shown === null ? 'Nothing yet' : likes(c.shown), c.failed ? 'bad' : '');
      el[id].note.textContent = waiting ? 'Waiting, shows' : 'Shows';
      for (const b of el[id].buttons) b.setAttribute('aria-disabled', waiting);
    }
    el.servers.forEach((node, i) => {
      const s = sim.servers[i];
      node.box.hidden = !s;
      if (!s) return;
      node.note.textContent = inDb ? 'In memory' : 'Count in memory';
      set(node, !s.up ? 'Off' : inDb ? 'No count' : String(s.count), !s.up ? 'bad' : at(s, 'work') ? 'here' : '');
      const [b] = node.buttons;
      b.textContent = s.up ? 'Turn off' : 'Turn on';
      b.setAttribute('aria-label', `${b.textContent} ${s.name}`);
    });
    el.db.note.textContent = inDb ? 'Count on disk' : 'Count';
    set(el.db, inDb ? String(sim.disk) : 'Not used', !inDb ? 'off' : sim.requests.some(r => r.stage === 'write') ? 'here' : '');

    const card = s => el.servers[sim.servers.indexOf(s)]?.box;
    const wires = sim.servers.flatMap(s => [
      ...['phone', 'laptop'].map(id => ({ a: el[id].box, b: card(s), off: !s.up })),
      ...(inDb ? [{ a: card(s), b: el.db.box, off: !s.up }] : []),
    ]);
    const like = r => r.kind === 'like';
    const messages = sim.requests.filter(r => card(r.server)).map(r => {
      const c = el[r.client].box, s = card(r.server), d = el.db.box;
      const m = {
        request: { a: c, b: s, text: like(r) ? 'Like' : 'Read', kind: 'ask' },
        query: { a: s, b: d, text: like(r) ? 'Add 1' : 'Read', kind: 'ask' },
        result: { a: d, b: s, text: String(r.value), kind: 'answer' },
        response: { a: s, b: c, text: likes(r.value), kind: 'answer' },
      }[r.stage];
      return m && { ...m, t: r.p };
    }).filter(Boolean);
    this.draw(wires, messages);
  }
}
define('client-server', ClientServerViz);
