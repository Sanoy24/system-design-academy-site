// The scroll story on the home page: one request, followed through the system in slow motion.
// Everything here is a function of how far the page is scrolled, so it plays backwards as well as forwards.
// Logic only, so Node can test it; system-view.js draws it.
import { along, route } from './system-sim.js';

/** Distances are in screens of scrolling. go: to get there. stay: while there. ms: the request's clock on arrival and on leaving. */
const PLACES = [
  { id: 'start', stay: 0.12, ms: [0, 0] },
  { id: 'tap', node: 'client', go: 0.95, stay: 0.4, ms: [0, 0], zoom: 1.2 },
  { id: 'balancer', node: 'lb', go: 0.55, stay: 0.4, ms: [20, 20], zoom: 1.1 },
  { id: 'crash', node: 's2', go: 0.55, stay: 0.55, ms: [21, 21], zoom: 1 },
  { id: 'server', node: 's3', go: 0.6, stay: 0.55, ms: [22, 27], zoom: 1.1 },
  { id: 'miss', node: 'cache', go: 0.55, stay: 0.55, ms: [28, 28], zoom: 1.15 },
  { id: 'database', node: 'db', go: 0.55, stay: 0.6, ms: [29, 41], zoom: 1.2 },
  { id: 'copy', node: 'cache', go: 0.55, stay: 0.4, ms: [42, 42], zoom: 1.15 },
  { id: 'home', node: 'client', go: 1.1, stay: 0.5, ms: [64, 64], zoom: 1.2 },
  { id: 'end', go: 1, stay: 0.45, ms: [64, 64] },
];
const nth = id => PLACES.findIndex(p => p.id === id);
const FOCUS = { client: 0.2, lb: 0.4, s: 0.9, cache: 0.3, db: 0.7 }; // height the camera looks at

const spans = [];
let sum = 0;
PLACES.forEach((p, i) => {
  if (p.go) { spans.push({ i: i - 1, j: i, from: sum, len: p.go }); sum += p.go; }
  spans.push({ i, j: i, from: sum, len: p.stay }); sum += p.stay;
});
export const LENGTH = sum;
export const TOTAL_MS = PLACES[nth('home')].ms[0];
/** Where to scroll to, to read one place. */
export const stopAt = id => { const s = spans.find(x => x.i === nth(id) && x.j === x.i); return s.from + s.len * 0.45; };

const clamp = v => Math.max(0, Math.min(1, v));
const ease = t => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;
const size = pts => pts.reduce((s, p, i) => (i ? s + Math.abs(p.x - pts[i - 1].x) + Math.abs(p.y - pts[i - 1].y) : 0), 0);
/** The first d units of a path. */
function part(pts, d) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const len = Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
    if (d <= len) { out.push(along([pts[i - 1], pts[i]], d)); return out; }
    out.push(pts[i]);
    d -= len;
  }
  return out;
}

/** The way the request takes to each place. It stops at the door of the server that dies, and turns back. */
function ways(n) {
  const door = route(n.lb, n.s2), stub = part(door, size(door) - 1.15);
  return {
    balancer: route(n.client, n.lb),
    crash: stub,
    server: [...stub].reverse().concat(route(n.lb, n.s3)),
    miss: route(n.s3, n.cache),
    database: route(n.cache, n.db),
    copy: route(n.db, n.cache, true),
    home: [...route(n.cache, n.s3, true), ...route(n.s3, n.lb, true), ...route(n.lb, n.client, true)],
  };
}

export function createRide(nodes) {
  const way = ways(nodes);
  return function ride(u) {
    u = Math.max(0, Math.min(LENGTH, u));
    const s = spans.find(x => u <= x.from + x.len) ?? spans.at(-1);
    const raw = clamp((u - s.from) / s.len), going = s.i !== s.j, t = going ? ease(raw) : 0;
    const a = PLACES[s.i], b = PLACES[s.j];
    /** How present a place is, 0 to 1: its text, and what happens there. */
    const near = id => { const i = nth(id); return !going ? +(i === s.i) : i === s.i ? 1 - clamp(raw / 0.4) : i === s.j ? clamp((raw - 0.6) / 0.4) : 0; };
    /** How far the stay at a place has come: 0 before it, 1 after it. */
    const stayed = id => { const i = nth(id); return s.i > i || (going && s.i === i) ? 1 : s.i === i ? raw : 0; };
    const look = p => { const n = nodes[p.node]; return { x: n.x, y: n.y, z: FOCUS[n.kind] }; };

    // The path behind the request, in two colours: the question going out, the answer coming back.
    const out = [], back = [];
    for (let i = nth('balancer'); i <= s.j; i++) {
      const w = way[PLACES[i].id];
      if (w) (i > nth('database') ? back : out).push(...(i === s.j && going ? part(w, size(w) * t) : w));
    }
    return {
      from: { look: a.node && look(a), zoom: a.zoom * (1 + 0.07 * (going ? 1 : raw)) },
      to: { look: b.node && look(b), zoom: b.zoom },
      t, near,
      detour: going && b.id === 'server' ? 2.1 * Math.sin(Math.PI * t) : 0, // back towards the balancer, with the request
      stayed, out, back,
      spot: (back.length ? back : out).at(-1) ?? null,
      slow: lerp(+!!a.node, +!!b.node, t), // 0: normal speed, everything in view. 1: slow motion, close up.
      lookAt: id => look(PLACES[nth(id)]),
      ms: going ? lerp(a.ms[1], b.ms[0], t) : lerp(a.ms[0], a.ms[1], raw),
      dead: stayed('crash') > 0.08 && s.i < nth('home'),
      open: {
        s3: ease(clamp(stayed('server') * 2.5)) * (s.i === nth('server') && going ? 1 - t : +(s.i <= nth('server'))),
        db: ease(clamp(stayed('database') * 2.5)) * (s.i === nth('database') && going ? 1 - t : +(s.i <= nth('database'))),
      },
      left: s.i === 0 ? u : Infinity, // screens scrolled since the headline
    };
  };
}
