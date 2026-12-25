// The running system on the home page. Logic only, so Node can test it; system-view.js draws it.
// A request walks client -> balancer -> server -> cache -> database and returns the way it came.
const at = (x, y) => ({ x, y });
const four = { s1: at(7, -4.2), s2: at(7, -1.4), s3: at(7, 1.4), s4: at(7, 4.2) };
const full = { client: at(0, 0), lb: at(3.5, 0), ...four, cache: at(10.5, 0), db: at(14, -1.9), db2: at(14, 1.9) };

export const SCENES = {
  one: { rate: 3.5, nodes: { client: at(0, 0), s1: at(4.5, 0), db: at(9, 0) } },
  crowd: { rate: 15, nodes: { client: at(0, 0), s1: at(4.5, 0), db: at(9, 0) } },
  scale: { rate: 17, nodes: { client: at(0, 0), lb: at(3.5, 0), ...four, db: at(11, 0) } },
  cache: { rate: 17, nodes: { client: at(0, 0), lb: at(3.5, 0), ...four, cache: at(10.5, 0), db: at(14, 0) } },
  failure: { rate: 14, nodes: full, failEvery: 9 },
  full: { rate: 14, nodes: full },
};
// workers: requests handled at once. time: seconds for each. room: places in the line before requests are lost.
const KINDS = {
  client: { workers: 0, time: 0, room: 0 },
  lb: { workers: 40, time: 0.05, room: 99 },
  s: { workers: 4, time: 0.5, room: 24 },
  cache: { workers: 20, time: 0.08, room: 99 },
  db: { workers: 4, time: 0.36, room: 24 },
};
const kindOf = id => id.replace(/\d/, '');
const SPEED = 6.5, HIT = 0.8, REBOOT = 6, STEP = 1 / 60;

/** Route between two nodes along the grid. Answers use a lane beside the requests. */
export function route(a, b, back) {
  const o = back ? 0.3 : 0, mx = (a.x + b.x) / 2 + o;
  return [at(a.x, a.y + o), at(mx, a.y + o), at(mx, b.y + o), at(b.x, b.y + o)];
}
export function along(points, d) {
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i], len = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
    if (d <= len && len) return at(p.x + (q.x - p.x) * d / len, p.y + (q.y - p.y) * d / len);
    d -= len;
  }
  return points.at(-1);
}

export class System {
  constructor(scene = 'full', random = Math.random) {
    this.random = random;
    this.nodes = {};
    this.moving = [];
    this.lostAt = []; // where requests were lost, for drawing
    this.left = 0;
    this.setScene(scene);
  }

  setScene(name) {
    const s = SCENES[name];
    this.scene = name;
    for (const id of Object.keys(this.nodes)) if (!s.nodes[id]) delete this.nodes[id];
    for (const [id, p] of Object.entries(s.nodes)) {
      this.nodes[id] ??= { id, kind: kindOf(id), ...KINDS[kindOf(id)], x: p.x, y: p.y, queue: [], busy: [], down: 0 };
      Object.assign(this.nodes[id], { tx: p.x, ty: p.y });
    }
    // Requests on a path that no longer exists leave with it.
    const ok = r => r.trail.every(id => this.nodes[id]) && (!r.to || this.nodes[r.to]) && (!r.from || this.nodes[r.from]) && (r.trail.includes('lb') || r.to === 'lb') === !!s.nodes.lb;
    this.moving = this.moving.filter(ok);
    for (const n of Object.values(this.nodes)) { n.queue = n.queue.filter(ok); n.busy = n.busy.filter(ok); if (!s.nodes.lb) n.down = 0; }
    this.spike = 0;
    this.next = 0;
    this.failIn = s.failEvery ? 2 : Infinity;
    this.stats = { sent: 0, answered: 0, lost: 0, base: this.active() };
  }

  /** Runs ahead, so a new scene opens already busy and its counters mean something. Blocks stay where they are drawn. */
  warm(seconds) {
    const drawn = Object.values(this.nodes).map(n => [n, n.x, n.y]);
    this.tick(seconds);
    for (const [n, x, y] of drawn) Object.assign(n, { x, y });
  }

  active() { return Object.values(this.nodes).reduce((n, x) => n + x.queue.length + x.busy.length, this.moving.length); }
  waiting() { return Object.values(this.nodes).reduce((n, x) => n + x.queue.length, 0); }
  servers() { return Object.values(this.nodes).filter(n => n.kind === 's'); }
  surge() { this.spike = 4; }

  kill(id) {
    const n = this.nodes[id];
    if (!n || n.kind !== 's' || n.down || this.servers().filter(s => !s.down).length < 2) return false;
    n.down = REBOOT;
    const stranded = [...n.queue, ...n.busy];
    n.queue = []; n.busy = [];
    stranded.forEach(r => this.retry(r, n));
    return true;
  }
  /** The balancer still has the request, so it sends it to a healthy server. */
  retry(r, n) {
    r.trail = ['client'];
    r.back = false;
    r.retried = true;
    this.send(r, n, 'lb');
  }
  send(r, from, to) {
    r.to = to; r.d = 0; r.from = from.id;
    this.moving.push(r);
  }
  lose(r, n) {
    this.stats.lost++;
    this.lostAt.push({ x: n.x, y: n.y, age: 0, drift: this.random() - 0.5 });
  }

  arrive(r) {
    const n = this.nodes[r.to];
    if (n.kind === 'client') { this.stats.answered++; return; }
    if (n.down) { this.retry(r, n); return; }
    if (r.back) { r.trail.pop(); this.send(r, n, r.trail.at(-1)); return; }
    r.trail.push(n.id);
    if (n.queue.length >= n.room) this.lose(r, n);
    else n.queue.push(r);
  }
  finish(r, n) {
    const has = id => this.nodes[id];
    let to;
    if (n.kind === 'lb') {
      const load = s => s.queue.length + s.busy.length + this.moving.reduce((k, m) => k + (m.to === s.id && !m.back), 0);
      const live = this.servers().filter(s => !s.down);
      const least = Math.min(...live.map(load));
      const ties = live.filter(s => load(s) === least);
      to = ties[Math.floor(this.random() * ties.length)].id;
    } else if (n.kind === 's') to = has('cache') ? 'cache' : 'db';
    else if (n.kind === 'cache' && this.random() >= HIT) to = has('db2') && this.random() < 0.5 ? 'db2' : 'db';
    if (to) { this.send(r, n, to); return; }
    r.back = true;
    r.trail.pop();
    this.send(r, n, r.trail.at(-1));
  }

  tick(dt) {
    for (this.left += dt; this.left >= STEP; this.left -= STEP) this.step(STEP);
  }
  step(dt) {
    const scene = SCENES[this.scene], nodes = Object.values(this.nodes);
    for (const n of nodes) {
      n.x += (n.tx - n.x) * Math.min(1, dt * 4);
      n.y += (n.ty - n.y) * Math.min(1, dt * 4);
      if (n.down) n.down = Math.max(0, n.down - dt);
    }
    if ((this.failIn -= dt) <= 0) {
      this.failIn = scene.failEvery;
      const s = this.servers();
      this.kill(s[Math.floor(this.random() * s.length)].id);
    }
    this.spike = Math.max(0, this.spike - dt);
    this.next -= dt;
    while (this.next <= 0) {
      this.next += -Math.log(1 - this.random()) / (scene.rate * (this.spike ? 2.4 : 1));
      this.stats.sent++;
      this.send({ trail: ['client'], back: false }, this.nodes.client, this.nodes.lb ? 'lb' : 's1');
    }
    const moving = this.moving;
    this.moving = [];
    for (const r of moving) {
      const a = this.nodes[r.from], b = this.nodes[r.to];
      r.d += SPEED * dt;
      if (r.d >= Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) this.arrive(r);
      else this.moving.push(r);
    }
    for (const n of nodes) {
      const busy = n.busy;
      n.busy = [];
      for (const r of busy) if ((r.wait -= dt) <= 0) this.finish(r, n); else n.busy.push(r);
      while (n.queue.length && n.busy.length < n.workers) {
        const r = n.queue.shift();
        r.wait = n.time * (0.6 + 0.8 * this.random());
        n.busy.push(r);
      }
    }
    for (const l of this.lostAt) l.age += dt;
    this.lostAt = this.lostAt.filter(l => l.age < 1.1);
  }
}
