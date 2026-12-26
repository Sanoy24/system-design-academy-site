// The diagram of the design workspace: cards on a sheet, arrows between them, and a panel for the selected one.
import { h, icon, plural } from './dom.js';
import { kinds, groups, CARD, GRID, place, freeSpot, ends, nameOf, newId, impact, join } from './design.js';

const shapes = {
  client: 'M4 5h16v11H4zM9 20h6M12 16v4',
  external: 'M7 17a4 4 0 0 1-.5-8A6 6 0 0 1 18 8.5a4.3 4.3 0 0 1-.5 8.5z',
  dns: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM4 12h16M12 4c-5 5-5 11 0 16M12 4c5 5 5 11 0 16',
  cdn: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 9V4M12 20v-5M9.5 13.5L5 16M14.5 13.5L19 16M9.5 10.5L5 8M14.5 10.5L19 8',
  lb: 'M4 12h5M9 12l8-6M9 12h8M9 12l8 6M17 6h3M17 12h3M17 18h3',
  gateway: 'M5 20V9l7-5 7 5v11M9 20v-7h6v7',
  service: 'M5 5h14v14H5zM5 10h14M8 7.5h.01',
  worker: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 4v3M12 17v3M4 12h3M17 12h3M6.3 6.300l2.2 2.200M15.5 15.5l2.2 2.200M17.7 6.300l-2.2 2.200M8.5 15.5l-2.2 2.2',
  scheduler: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2',
  sql: 'M5 6.5c0-3 14-3 14 0v11c0 3-14 3-14 0zM5 6.5c0 3 14 3 14 0M5 12c0 3 14 3 14 0',
  nosql: 'M5 5h6v6H5zM13 5h6v6h-6zM5 13h6v6H5zM13 13h6v6h-6z',
  cache: 'M13 3L6 13h5l-1 8 8-11h-6z',
  object: 'M12 3.5l8 4.5v8l-8 4.5L4 16V8zM4 8l8 4.5L20 8M12 12.5v8',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  queue: 'M3 8h18v8H3zM9 8v8M15 8v8',
  log: 'M5 5h14M5 9.700h14M5 14.300h14M5 19h9',
};
const NS = 'http://www.w3.org/2000/svg';
const s = (tag, props = {}, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(props)) if (v != null && v !== false) el.setAttribute(k, v); el.append(...kids); return el; };
const snap = v => Math.round(v / GRID) * GRID;
const short = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

/** d: the design. changed(): called after every change to it. */
export function buildBoard(d, changed, start = null) {
  let picked = null, stopped = null, wire = null;
  const undo = [], cards = new Map();
  const node = id => d.nodes.find(n => n.id === id), link = id => d.links.find(l => l.id === id);

  const lines = s('g'), draft = s('path', { class: 'ws-draft' });
  const svg = s('svg', { 'aria-hidden': 'true' },
    s('defs', {}, ...['', 'here', 'bad'].map(k => s('marker', { id: `ws-tip${k}`, class: `ws-tip ${k}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, s('path', { d: 'M0 0L10 5L0 10z' })))),
    lines, draft);
  const empty = h('div', { class: 'ws-empty' }, h('p', {}, 'Choose a component above to place it here.'),
    h('button', { type: 'button', class: 'btn', onclick: () => example() }, 'Start with a client, a service and a database'));
  const sheet = h('div', { class: 'ws-sheet' }, svg);
  const scroller = h('div', { class: 'ws-scroll', tabindex: '0', role: 'region', 'aria-label': 'Diagram' }, sheet);
  const panel = h('aside', { class: 'ws-panel', 'aria-label': 'Selected component' });
  const result = h('div', { class: 'ws-result', role: 'status' });
  const undoBtn = h('button', { type: 'button', class: 'btn', onclick: back }, 'Undo');
  const palette = h('div', { class: 'ws-palette' }, groups.map(g => h('div', { role: 'group', 'aria-label': g }, Object.entries(kinds).filter(([, k]) => k.group === g).map(([id, k]) => h('button', { type: 'button', class: 'ws-add', title: `Add: ${k.name}`, onclick: () => add(id) }, icon('kind', shapes[id]), k.name)))));
  const root = h('div', { class: 'ws-diagram' }, palette, h('div', { class: 'ws-main' }, h('div', { class: 'ws-frame' }, scroller, empty), panel), result);

  // ---- changes ----
  const keep = () => { undo.push(JSON.stringify([d.nodes, d.links])); if (undo.length > 100) undo.shift(); };
  function back() {
    if (!undo.length) return;
    [d.nodes, d.links] = JSON.parse(undo.pop());
    if (picked && !node(picked) && !link(picked)) picked = null;
    if (stopped && !node(stopped)) stopped = null;
    done();
  }
  function done() { changed(); draw(); inspect(); }

  function add(kind) {
    keep();
    const near = picked && node(picked);
    // to the right of the selected one, or on the next row when that would be out of sight
    const next = near && snap(near.x + CARD.w + 64), fits = near && next + CARD.w <= Math.max(scroller.scrollLeft + scroller.clientWidth, 640);
    const at = near ? freeSpot(d.nodes, fits ? next : 40, fits ? near.y : near.y + 2 * CARD.h) : freeSpot(d.nodes, snap(scroller.scrollLeft) + 40, snap(scroller.scrollTop) + 40);
    const n = { id: newId(), kind, name: '', job: '', copies: 1, ...at };
    d.nodes.push(n);
    picked = n.id;
    done();
    reveal(n);
  }
  function example() {
    keep();
    const make = (kind, x) => { const n = { id: newId(), kind, name: '', job: '', copies: 1, x, y: 140 }; d.nodes.push(n); return n.id; };
    const [a, b, c] = [make('client', 40), make('service', 260), make('sql', 480)];
    d.links.push({ id: newId(), from: a, to: b, label: '', later: false }, { id: newId(), from: b, to: c, label: '', later: false });
    picked = b;
    done();
  }
  function connect(from, to) {
    if (from === to) return;
    const old = d.links.find(l => l.from === from && l.to === to);
    if (old) { pick(old.id); return; }
    keep();
    // sending to or from a queue or a log is normally work for later
    const later = ['queue', 'log'].includes(node(from).kind) || ['queue', 'log'].includes(node(to).kind);
    const l = { id: newId(), from, to, label: '', later };
    d.links.push(l);
    picked = l.id;
    done();
  }
  function remove(id) {
    keep();
    const next = link(id)?.from ?? null;
    d.nodes = d.nodes.filter(n => n.id !== id);
    d.links = d.links.filter(l => l.id !== id && l.from !== id && l.to !== id);
    if (stopped === id) stopped = null;
    picked = next;
    done();
    (cards.get(next) ?? scroller).focus();
  }
  function pick(id) {
    if (picked === id) return;
    picked = id;
    draw(); inspect();
  }
  function reveal(n) {
    const pad = 30, v = scroller;
    if (n.x < v.scrollLeft + pad || n.x + CARD.w > v.scrollLeft + v.clientWidth - pad) v.scrollLeft = n.x - pad;
    if (n.y < v.scrollTop + pad || n.y + CARD.h > v.scrollTop + v.clientHeight - pad) v.scrollTop = n.y - pad;
  }

  // ---- drawing ----
  function draw() {
    const hit = stopped ? impact(d, stopped) : null;
    const state = id => (!hit ? null : id === stopped ? 'off' : hit.down.includes(id) ? 'bad' : hit.slower.includes(id) || hit.waiting.includes(id) ? 'late' : null);
    for (const [id, el] of cards) if (!node(id)) { el.remove(); cards.delete(id); }
    for (const n of d.nodes) {
      let el = cards.get(n.id);
      if (!el) cards.set(n.id, el = card(n.id));
      if (!el.isConnected) sheet.append(el);
      const k = kinds[n.kind], st = state(n.id);
      el.style.transform = `translate(${n.x}px, ${n.y}px)`;
      el.setAttribute('aria-pressed', n.id === picked);
      el.setAttribute('aria-label', [nameOf(n), n.name.trim() && k.name, n.copies > 1 && plural(n.copies, 'copy').replace('copys', 'copies'), { off: 'stopped', bad: 'stops with it', late: 'slower or late' }[st]].filter(Boolean).join(', '));
      if (st) el.dataset.state = st; else delete el.dataset.state;
      el.firstChild.replaceChildren(icon('kind', shapes[n.kind]), h('span', { class: 'ws-name' }, nameOf(n)), n.copies > 1 ? h('span', { class: 'ws-copies' }, `×${n.copies}`) : '');
    }
    drawLinks(state);
    empty.hidden = d.nodes.length > 0;
    undoBtn.disabled = !undo.length;
    const names = list => join(list.map(id => nameOf(node(id))));
    result.replaceChildren(...(hit ? [h('p', {}, h('strong', {}, `${nameOf(node(stopped))} has stopped, every copy of it.`), ' ',
      hit.down.length ? `These cannot answer without it: ${names(hit.down)}. ` : 'Nothing that waits for an answer needs it. ',
      hit.slower.length ? `Slower, if they can go on without the cache: ${names(hit.slower)}. ` : '',
      hit.waiting.length ? `Passing work without waiting: ${names(hit.waiting)}. That work is late, or lost if nobody keeps it.` : ''),
    h('p', { class: 'aside' }, 'This follows the arrows only. A timeout, a fallback or an old copy can save a caller: if yours has one, write it under Failures.')] : []));
  }
  function drawLinks(state = () => null) {
    const right = Math.max(...d.nodes.map(n => n.x), 0) + CARD.w + 40, bottom = Math.max(...d.nodes.map(n => n.y), 0) + CARD.h + 100;
    sheet.style.width = `max(100%, ${right}px)`;
    sheet.style.height = `max(100%, ${bottom}px)`;
    const pairs = new Set(d.links.map(l => l.from + l.to));
    lines.replaceChildren(...d.links.map(l => {
      const a = node(l.from), b = node(l.to), p = ends(a, b, pairs.has(l.to + l.from));
      const bad = state(l.from) === 'bad' && ['off', 'bad'].includes(state(l.to)) && !l.later;
      const look = l.id === picked ? 'here' : bad ? 'bad' : '';
      const path = `M${p.from.x} ${p.from.y}L${p.to.x} ${p.to.y}`;
      const g = s('g', { class: `ws-link ${look}` }, s('path', { d: path, class: 'ws-line', 'stroke-dasharray': l.later ? '5 5' : null, 'marker-end': `url(#ws-tip${look})` }), s('path', { d: path, class: 'ws-hit' }));
      if (l.label.trim()) { const t = s('text', { x: p.mid.x, y: p.mid.y - 7 }); t.textContent = short(l.label.trim(), 28); g.append(t); }
      g.addEventListener('click', () => pick(l.id));
      return g;
    }));
  }

  // ---- a card: click or focus selects, drag moves, the dot on its right side draws an arrow ----
  function card(id) {
    const handle = h('span', { class: 'ws-handle', title: 'Drag to another component to connect them' });
    const el = h('div', { class: 'ws-card', role: 'button', tabindex: '0', style: `width:${CARD.w}px;height:${CARD.h}px` }, h('div', { class: 'ws-face' }), handle);
    let from = null, moved = false;
    el.addEventListener('focus', () => pick(id));
    el.addEventListener('pointerdown', e => {
      if (e.button || e.target === handle) return;
      const n = node(id);
      from = { x: e.clientX - n.x, y: e.clientY - n.y, sx: e.clientX, sy: e.clientY };
      moved = false;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', e => {
      if (!from) return;
      if (!moved && Math.hypot(e.clientX - from.sx, e.clientY - from.sy) < 4) return;
      if (!moved) { moved = true; keep(); el.classList.add('moving'); }
      Object.assign(node(id), place(e.clientX - from.x, e.clientY - from.y));
      draw();
    });
    const drop = () => {
      if (moved) { const n = node(id); Object.assign(n, place(snap(n.x), snap(n.y))); el.classList.remove('moving'); done(); }
      from = null; moved = false;
    };
    el.addEventListener('pointerup', drop);
    el.addEventListener('pointercancel', drop);
    el.addEventListener('keydown', e => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (step) {
        e.preventDefault();
        if (!e.repeat) keep();
        const n = node(id);
        Object.assign(n, place(n.x + step[0] * GRID, n.y + step[1] * GRID));
        changed(); draw(); reveal(n);
      }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(id); }
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(id); panel.querySelector('input')?.focus(); }
    });

    const point = e => { const r = sheet.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const over = e => { const t = document.elementFromPoint(e.clientX, e.clientY)?.closest('.ws-card'); return t && t !== el ? [...cards].find(([, c]) => c === t)?.[0] : null; };
    handle.addEventListener('pointerdown', e => { if (e.button) return; e.preventDefault(); wire = id; handle.setPointerCapture(e.pointerId); });
    handle.addEventListener('pointermove', e => {
      if (wire !== id) return;
      const n = node(id), p = point(e), to = over(e);
      draft.setAttribute('d', `M${n.x + CARD.w} ${n.y + CARD.h / 2}L${p.x} ${p.y}`);
      for (const [k, c] of cards) c.classList.toggle('target', k === to);
    });
    const end = (e, ok) => {
      if (wire !== id) return;
      wire = null;
      draft.removeAttribute('d');
      for (const c of cards.values()) c.classList.remove('target');
      const to = ok && over(e);
      if (to) connect(id, to); else pick(id);
    };
    handle.addEventListener('pointerup', e => end(e, true));
    handle.addEventListener('pointercancel', e => end(e, false));
    return el;
  }
  scroller.addEventListener('click', e => { if (e.target === sheet || e.target === svg || e.target === scroller) pick(null); });
  root.addEventListener('keydown', e => {
    if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.target.closest('input, textarea')) { e.preventDefault(); back(); }
  });

  // ---- the panel ----
  let boxes = 0;
  function field(label, control, note) {
    const id = `ws-f${++boxes}`;
    control.id = id;
    return h('div', { class: 'ws-field' }, h('label', { for: id }, label), control, note && h('p', { class: 'aside' }, note));
  }
  // one undo step for each visit to a text box, taken at the first key
  function typed(control, set) {
    let fresh = true;
    control.addEventListener('focus', () => { fresh = true; });
    control.addEventListener('input', () => { if (fresh) { keep(); fresh = false; } set(control.value); changed(); draw(); });
    return control;
  }
  const select = (options, value, onchange) => { const el = h('select', { onchange: () => onchange(el.value) }, options.map(([v, t]) => h('option', { value: v }, t))); el.value = value; return el; };

  function inspect() {
    const n = picked && node(picked), l = picked && link(picked);
    if (n) {
      const name = typed(h('input', { type: 'text', maxlength: '60', placeholder: kinds[n.kind].name, autocomplete: 'off' }), v => { n.name = v; });
      name.value = n.name;
      const copies = typed(h('input', { type: 'number', min: '1', max: '9999', inputmode: 'numeric' }), v => { n.copies = Math.min(9999, Math.max(1, Math.round(Number(v)) || 1)); });
      copies.value = n.copies;
      copies.addEventListener('change', () => { copies.value = n.copies; });
      const job = typed(h('textarea', { rows: '4', maxlength: '2000' }), v => { n.job = v; });
      job.value = n.job;
      const others = d.nodes.filter(x => x !== n && !d.links.some(k => k.from === n.id && k.to === x.id));
      const mine = d.links.filter(k => k.from === n.id || k.to === n.id);
      panel.replaceChildren(
        field('Name', name),
        h('div', { class: 'ws-two' }, field('Type', select(Object.entries(kinds).map(([k, v]) => [k, v.name]), n.kind, v => { keep(); n.kind = v; done(); })), n.kind !== 'client' && field('Copies', copies)),
        field('Responsibility', job, kinds[n.kind].ask),
        others.length ? field('Connect to', select([['', 'Choose a component'], ...others.map(x => [x.id, nameOf(x)])], '', v => v && connect(n.id, v))) : '',
        mine.length ? h('div', { class: 'ws-field' }, h('span', { class: 'ws-label' }, 'Connections'), h('ul', { class: 'plain' }, mine.map(k => h('li', {}, h('button', { type: 'button', class: 'ws-row', onclick: () => pick(k.id) },
          k.from === n.id ? `To ${nameOf(node(k.to))}` : `From ${nameOf(node(k.from))}`, h('span', { class: 'aside' }, k.label.trim() ? ` ${k.label.trim()}` : '')))))) : '',
        h('p', { class: 'actions' }, n.kind !== 'client' && h('button', { type: 'button', class: 'btn', onclick: () => { stopped = stopped === n.id ? null : n.id; draw(); inspect(); } }, stopped === n.id ? 'Start it again' : 'Stop it'),
          h('button', { type: 'button', class: 'btn quiet', onclick: () => remove(n.id) }, 'Remove'), undoBtn));
    } else if (l) {
      const label = typed(h('input', { type: 'text', maxlength: '60', placeholder: 'For example: GET /orders', autocomplete: 'off' }), v => { l.label = v; });
      label.value = l.label;
      panel.replaceChildren(
        h('p', { class: 'ws-title' }, `${nameOf(node(l.from))} → ${nameOf(node(l.to))}`),
        field('What travels on it', label),
        field('The sender', select([['now', 'waits for the answer'], ['later', 'goes on without waiting']], l.later ? 'later' : 'now', v => { keep(); l.later = v === 'later'; done(); }), 'A dashed arrow does not wait. If the other side stops, the sender can still go on.'),
        h('p', { class: 'actions' },
          !d.links.some(k => k.from === l.to && k.to === l.from) && h('button', { type: 'button', class: 'btn', onclick: () => { keep(); [l.from, l.to] = [l.to, l.from]; done(); } }, 'Turn round'),
          h('button', { type: 'button', class: 'btn quiet', onclick: () => remove(l.id) }, 'Remove'), undoBtn));
    } else {
      panel.replaceChildren(h('p', { class: 'ws-title' }, 'Nothing selected'),
        h('p', {}, 'Click a component or an arrow to describe it. Drag a component to move it.'),
        h('p', {}, 'To connect two, drag the dot on the right side of one onto the other. An arrow points from the one that asks or sends to the one that receives.'),
        h('p', { class: 'aside' }, 'Keyboard: Tab to a component, arrow keys to move it, Enter to describe it, Delete to remove it.'),
        h('p', { class: 'actions' }, undoBtn));
    }
  }

  if (start && node(start)) picked = start;
  draw(); inspect();
  return { root, shown: () => { if (picked && node(picked)) reveal(node(picked)); } };
}
