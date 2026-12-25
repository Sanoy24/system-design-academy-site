// Draws the home page system: blocks on a floor, seen from above at an angle, with requests as moving lights.
import { System, along, route } from './system-sim.js';

const COS = Math.cos(Math.PI / 6), SIN = 0.5;
const SHAPE = { // half width, half depth, height, in grid units
  client: [0.85, 1.5, 0.28], lb: [0.55, 1.5, 0.75], s: [0.8, 0.8, 1.9], cache: [0.8, 1.7, 0.5], db: [0.85, 0.85, 1.25],
};
const LABEL = { client: 'Visitors', lb: 'Load balancer', s: 'Server', cache: 'Cache', db: 'Database' };
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function mix(a, b, t) { return a.map((v, i) => Math.round(v + (b[i] - v) * t)); }
const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const hex = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));

const AHEAD = 8; // seconds: long enough for a line to fill and answers to get home

/** region(scene, width, height) says where on the canvas the system should sit: { x, y, w, h }. */
export function createView(canvas, { scene, region, onStats }) {
  const ctx = canvas.getContext('2d');
  const sys = new System(scene);
  sys.tick(5); // traffic is already flowing when the page opens
  const level = {}; // how far each block has risen, 0 to 1
  const heat = {};
  let W = 0, H = 0, cam = null, colors, sprites, light, hover = null, frame = 0, last = 0, paused = reduced.matches, visible = true, told = 0;
  const pointer = { x: 0, y: 0, sx: 0, sy: 0 };

  function readTheme() {
    const css = getComputedStyle(document.documentElement);
    const v = n => hex(css.getPropertyValue(n).trim());
    light = document.documentElement.dataset.theme === 'light';
    colors = { bg: v('--bg'), surface: v('--surface'), raised: v('--raised'), line: v('--line'), edge: v('--edge'), text: v('--text'), muted: v('--muted'), strong: v('--strong'), request: v('--link'), here: v('--here'), ok: v('--ok'), bad: v('--bad') };
    sprites = Object.fromEntries(['request', 'here', 'ok', 'bad'].map(k => {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d'), grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, light ? rgb(colors[k]) : rgb(mix(colors[k], [255, 255, 255], 0.75)));
      grad.addColorStop(0.14, rgb(colors[k], light ? 1 : 0.95));
      grad.addColorStop(0.3, rgb(colors[k], light ? 0.2 : 0.32));
      grad.addColorStop(1, rgb(colors[k], 0));
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
      return [k, c];
    }));
  }

  const iso = (x, y, z = 0) => [(x - y) * COS, (x + y) * SIN - z];
  const P = (x, y, z = 0) => { const [a, b] = iso(x, y, z); return [cam.x + a * cam.k, cam.y + b * cam.k]; };

  function aim() {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const n of Object.values(sys.nodes)) {
      const [w, d, h] = SHAPE[n.kind];
      for (const [dx, dy, z] of [[-w, -d, h], [w, d, -0.9], [-w, d, 0], [w, -d, 0]]) {
        const [a, b] = iso(n.tx + dx, n.ty + dy, z);
        x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b);
      }
    }
    const r = region(sys.scene, W, H);
    const k = Math.min(r.w / (x1 - x0), r.h / (y1 - y0), 74);
    return { k, x: r.x + r.w / 2 - (x0 + x1) / 2 * k, y: r.y + r.h / 2 - (y0 + y1) / 2 * k };
  }

  function poly(points, fill, stroke) {
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
  }
  function box(x, y, z, w, d, h, tone, edge) {
    const top = mix(tone, light ? [255, 255, 255] : [255, 255, 255], light ? 0.5 : 0.1);
    poly([P(x - w, y + d, z), P(x + w, y + d, z), P(x + w, y + d, z + h), P(x - w, y + d, z + h)], rgb(mix(tone, [0, 0, 0], light ? 0.06 : 0.18)), edge);
    poly([P(x + w, y + d, z), P(x + w, y - d, z), P(x + w, y - d, z + h), P(x + w, y + d, z + h)], rgb(mix(tone, [0, 0, 0], light ? 0.14 : 0.42)), edge);
    poly([P(x - w, y - d, z + h), P(x + w, y - d, z + h), P(x + w, y + d, z + h), P(x - w, y + d, z + h)], rgb(top), edge);
  }
  function glow(kind, x, y, z, size, alpha = 1) {
    const [px, py] = P(x, y, z), s = size * cam.k;
    ctx.globalAlpha = alpha;
    ctx.drawImage(sprites[kind], px - s / 2, py - s / 2, s, s);
    ctx.globalAlpha = 1;
  }

  function floor() {
    // Dots at grid points, fading away from the system, so the floor reads as endless.
    const [cx, cy] = [cam.x + iso(7, 0)[0] * cam.k, cam.y + iso(7, 0)[1] * cam.k];
    const reach = Math.max(W, H) * 0.75;
    ctx.fillStyle = rgb(colors.edge);
    for (let x = -14; x <= 28; x++) for (let y = -16; y <= 16; y++) {
      const [px, py] = P(x, y);
      if (px < -4 || py < -4 || px > W + 4 || py > H + 4) continue;
      const a = 1 - Math.hypot(px - cx, (py - cy) * 1.5) / reach;
      if (a <= 0) continue;
      ctx.globalAlpha = a * 0.55;
      ctx.fillRect(px - 0.8, py - 0.8, 1.6, 1.6);
    }
    ctx.globalAlpha = 1;
  }

  function links() {
    const n = sys.nodes, list = Object.values(n), out = [];
    const servers = list.filter(x => x.kind === 's'), dbs = list.filter(x => x.kind === 'db');
    if (n.lb) { out.push([n.client, n.lb]); servers.forEach(s => out.push([n.lb, s])); } else out.push([n.client, n.s1]);
    servers.forEach(s => (n.cache ? [n.cache] : dbs).forEach(t => out.push([s, t])));
    if (n.cache) dbs.forEach(d => out.push([n.cache, d]));
    ctx.lineJoin = 'round';
    for (const [a, b] of out) {
      const dead = a.down || b.down;
      ctx.beginPath();
      route(a, b).forEach((p, i) => { const [x, y] = P(p.x, p.y); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      ctx.globalAlpha = Math.min(level[a.id] ?? 0, level[b.id] ?? 0) * (dead ? 0.35 : 1);
      ctx.strokeStyle = rgb(light ? colors.edge : mix(colors.line, colors.edge, 0.45), light ? 0.6 : 1);
      ctx.lineWidth = Math.max(1, cam.k * 0.035);
      ctx.setLineDash(dead ? [4, 6] : []);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  function lights() {
    ctx.globalCompositeOperation = light ? 'source-over' : 'lighter';
    for (const r of sys.moving) {
      const pts = route(sys.nodes[r.from], sys.nodes[r.to], r.back);
      const kind = r.back ? 'ok' : r.retried ? 'here' : 'request';
      for (let i = 5; i >= 0; i--) { // the tail
        const d = r.d - i * 0.13;
        if (d < 0) continue;
        const p = along(pts, d);
        glow(kind, p.x, p.y, 0.05, i ? 0.42 - i * 0.04 : 0.95, i ? 0.42 - i * 0.065 : 1);
      }
    }
    for (const n of Object.values(sys.nodes)) { // the line in front of a busy block
      const [w] = SHAPE[n.kind];
      n.queue.forEach((r, i) => glow(n.queue.length > 10 ? 'bad' : 'here', n.x - w - 0.35 - Math.floor(i / 4) * 0.36, n.y - 0.54 + (i % 4) * 0.36, 0.08, 0.7));
    }
    for (const l of sys.lostAt) glow('bad', l.x - 0.9 + l.drift, l.y + l.drift, 0.6 + l.age * 2.6, 1.3, 1 - l.age / 1.1);
    ctx.globalCompositeOperation = 'source-over';
  }

  function block(n, time) {
    const up = level[n.id], [w, d, full] = SHAPE[n.kind];
    if (up < 0.01) return;
    const dead = n.down > 0;
    const hot = heat[n.id] ?? 0;
    const h = full * up * (dead ? 0.55 : 1);
    const tone = light ? mix(colors.surface, colors.edge, 0.16) : mix(colors.raised, colors.edge, n.id === hover ? 0.55 : 0.12);
    const edgeColor = dead || hot > 0.75 ? colors.bad : n.id === hover ? colors.here : colors.edge;
    const edge = rgb(edgeColor, light ? 0.9 : 0.8);
    const { x, y } = n;
    ctx.globalAlpha = Math.min(1, up * 1.5);
    const [gx, gy] = P(x, y), gr = cam.k * 2.6; // light or shadow on the floor
    const g = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
    g.addColorStop(0, light ? 'rgba(30,50,60,.16)' : rgb(dead || hot > 0.75 ? colors.bad : colors.request, 0.1 + 0.14 * hot));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);

    if (n.kind === 'db') {
      const rx = w * cam.k * 1.2, ry = rx * 0.56, discs = 3;
      for (let i = 0; i < discs; i++) {
        const z0 = h * i / discs, z1 = h * (i + 0.82) / discs;
        const [cx, y0] = P(x, y, z0), y1 = P(x, y, z1)[1];
        const side = ctx.createLinearGradient(cx - rx, 0, cx + rx, 0);
        side.addColorStop(0, rgb(mix(tone, [0, 0, 0], light ? 0.02 : 0.1)));
        side.addColorStop(1, rgb(mix(tone, [0, 0, 0], light ? 0.16 : 0.45)));
        ctx.beginPath(); ctx.ellipse(cx, y0, rx, ry, 0, 0, Math.PI); ctx.lineTo(cx - rx, y1); ctx.ellipse(cx, y1, rx, ry, 0, Math.PI, 0, true); ctx.closePath();
        ctx.fillStyle = side; ctx.fill(); ctx.strokeStyle = edge; ctx.lineWidth = 1; ctx.stroke();
        ctx.beginPath(); ctx.ellipse(cx, y1, rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = rgb(mix(tone, [255, 255, 255], light ? 0.5 : 0.1)); ctx.fill(); ctx.stroke();
      }
    } else if (n.kind === 's') {
      const units = 4;
      for (let i = 0; i < units; i++) {
        const z = h * i / units;
        box(x, y, z, w, d, h * 0.84 / units, tone, edge);
        // Lights on the front show how many workers are busy.
        for (let k = 0; k < 4; k++) {
          const on = !dead && n.busy.length > i && (k === 0 || Math.sin(time * 9 + i * 5 + k * 2.3 + y) > 0);
          const c = dead ? (Math.sin(time * 6) > 0 ? colors.bad : colors.line) : on ? (hot > 0.75 ? colors.bad : colors.ok) : colors.edge;
          const lx = x - w + 0.28 + k * 0.26, z0 = z + h * 0.24 / units, z1 = z + h * 0.6 / units;
          poly([P(lx, y + d, z0), P(lx + 0.15, y + d, z0), P(lx + 0.15, y + d, z1), P(lx, y + d, z1)], rgb(c));
        }
      }
    } else if (n.kind === 'client') {
      for (let i = 0; i < 2; i++) for (let j = 0; j < 4; j++) {
        const bob = 0.1 + 0.09 * Math.sin(time * 1.8 + i * 2 + j * 1.3);
        box(x - 0.42 + i * 0.84, y - 1.2 + j * 0.8, 0, 0.27, 0.27, (h + bob) * up, mix(tone, colors.request, 0.35), rgb(colors.request, 0.75));
      }
    } else {
      box(x, y, 0, w, d, h, n.kind === 'cache' ? mix(tone, colors.here, 0.18) : tone, n.kind === 'cache' ? rgb(colors.here, 0.85) : edge);
      const rows = n.kind === 'cache' ? 6 : 3;
      for (let i = 0; i < rows; i++) {
        const yy = y - d + (i + 0.5) * 2 * d / rows, on = n.busy.length > i;
        poly([P(x - w * 0.6, yy - 0.1, h), P(x + w * 0.6, yy - 0.1, h), P(x + w * 0.6, yy + 0.1, h), P(x - w * 0.6, yy + 0.1, h)], rgb(n.kind === 'cache' ? colors.here : colors.request, on ? 0.95 : 0.25));
      }
    }
    ctx.globalAlpha = 1;
  }

  function labels() {
    if (cam.k < 17) return;
    const size = Math.max(12, Math.min(15, cam.k * 0.36));
    ctx.font = `500 ${size}px "Plex Sans", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    for (const n of Object.values(sys.nodes)) {
      if (n.kind === 's' && !n.down && n.id !== hover && sys.nodes.lb && n.id !== 's4') continue;
      const text = n.down ? 'Down' : n.id === hover ? 'Break it' : n.id === 's4' ? 'Servers' : n.id === 'db2' ? 'Copy' : LABEL[n.kind];
      const [, d] = SHAPE[n.kind];
      const [x, y] = P(n.x + 0.2, n.y + d + 0.35);
      ctx.globalAlpha = level[n.id] ?? 0;
      ctx.strokeStyle = rgb(colors.bg, 0.9); ctx.lineWidth = 5; ctx.lineJoin = 'round';
      ctx.strokeText(text, x, y + size);
      ctx.fillStyle = rgb(n.down ? colors.bad : n.id === hover ? colors.here : colors.text);
      ctx.fillText(text, x, y + size);
    }
    ctx.globalAlpha = 1;
  }

  function draw(time) {
    ctx.clearRect(0, 0, W, H);
    floor(); links(); lights();
    Object.values(sys.nodes).sort((a, b) => a.x + a.y - b.x - b.y).forEach(n => block(n, time));
    labels();
  }

  function advance(dt) {
    sys.tick(dt);
    let i = 0;
    for (const id of Object.keys(level)) if (!sys.nodes[id]) delete level[id];
    for (const n of Object.values(sys.nodes)) {
      level[n.id] ??= -0.12 * i++; // blocks rise one after another
      level[n.id] = level[n.id] < 0 ? Math.min(0, level[n.id] + dt) + 1e-6 : level[n.id] + (1 - level[n.id]) * Math.min(1, dt * 5);
      const h = Math.min(1, n.queue.length / 14);
      heat[n.id] = (heat[n.id] ?? 0) + (h - (heat[n.id] ?? 0)) * Math.min(1, dt * 3);
    }
    pointer.sx += (pointer.x - pointer.sx) * Math.min(1, dt * 3);
    pointer.sy += (pointer.y - pointer.sy) * Math.min(1, dt * 3);
    const goal = aim();
    goal.x += pointer.sx * 14; goal.y += pointer.sy * 10;
    const t = Math.min(1, dt * 3.2);
    cam = cam ? { k: cam.k + (goal.k - cam.k) * t, x: cam.x + (goal.x - cam.x) * t, y: cam.y + (goal.y - cam.y) * t } : goal;
  }

  function loop(now) {
    frame = 0;
    const dt = Math.min(0.05, (now - last) / 1000 || 0);
    last = now;
    advance(dt);
    draw(now / 1000);
    if (now - told > 200) { told = now; onStats?.({ ...sys.stats, waiting: sys.waiting(), down: sys.servers().filter(s => s.down).length }); }
    run();
  }
  function run() {
    if (!frame && !paused && visible && !document.hidden && canvas.isConnected) frame = requestAnimationFrame(loop);
  }
  /** One still picture, for reduced motion and while paused. */
  function still(seconds) {
    if (!W) return;
    for (let i = 0; i < seconds * 30; i++) advance(1 / 30);
    cam = aim();
    draw(1);
    onStats?.({ ...sys.stats, waiting: sys.waiting(), down: 0 });
  }

  function resize() {
    const r = canvas.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (!r.width || (r.width === W && r.height === H)) return;
    W = r.width; H = r.height;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cam = aim();
    if (paused) still(Object.keys(level).length ? 0 : 6); else draw(last / 1000);
  }

  function serverAt(e) {
    if (!cam) return null; // the pointer can move before the canvas has a size
    const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = null;
    for (const n of sys.servers()) {
      if (n.down || !sys.nodes.lb) continue;
      const [x, y] = P(n.x, n.y, 0.8);
      const dist = Math.hypot(mx - x, (my - y) * 0.8);
      if (dist < Math.max(24, cam.k * 1.15) && (!best || dist < best.dist)) best = { id: n.id, dist };
    }
    return best?.id ?? null;
  }
  canvas.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || paused) return;
    pointer.x = e.offsetX / W - 0.5; pointer.y = e.offsetY / H - 0.5;
    hover = serverAt(e);
    canvas.style.cursor = hover ? 'pointer' : '';
  });
  canvas.addEventListener('pointerleave', () => { hover = null; pointer.x = pointer.y = 0; });
  canvas.addEventListener('click', e => { const id = !paused && serverAt(e); if (id) { sys.kill(id); hover = null; } });

  const seen = new IntersectionObserver(([e]) => { visible = e.isIntersecting; last = performance.now(); run(); });
  const size = new ResizeObserver(resize);
  const wake = () => { last = performance.now(); run(); };
  const retheme = () => { readTheme(); if (paused && cam) draw(1); };
  readTheme();
  size.observe(canvas);
  seen.observe(canvas);
  document.addEventListener('visibilitychange', wake);
  document.addEventListener('themechange', retheme);
  document.fonts.ready.then(() => { if (paused && cam) draw(1); });

  return {
    setScene(name) {
      if (name === sys.scene) return;
      sys.setScene(name);
      sys.warm(AHEAD);
      hover = null;
      told = 0; // show the new counters on the next frame
      if (paused) still(0);
    },
    breakOne() { const up = sys.servers().filter(s => !s.down); return up.length > 1 && sys.kill(up[Math.floor(Math.random() * up.length)].id); },
    surge: () => sys.surge(),
    get paused() { return paused; },
    set paused(v) { paused = v; if (v) { cancelAnimationFrame(frame); frame = 0; } else wake(); },
    destroy() {
      cancelAnimationFrame(frame); paused = true;
      size.disconnect(); seen.disconnect();
      document.removeEventListener('visibilitychange', wake);
      document.removeEventListener('themechange', retheme);
    },
  };
}
