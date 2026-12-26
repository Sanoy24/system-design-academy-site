// A design made in the workspace: its data, what depends on what, and the review. No drawing, so Node can test it.
export const CARD = { w: 156, h: 60 };
export const BOARD = { w: 4000, h: 3000 };
export const GRID = 20;

// kind: [name, group, question to answer about it]
const kindList = {
  client: ['Client', 'Outside', 'Who uses it, on what, and what do they send?'],
  external: ['Outside service', 'Outside', 'Who runs it, and what do you do when it is slow or down?'],
  dns: ['DNS', 'Entry', 'What does it answer, and for how long is that answer cached?'],
  cdn: ['CDN', 'Entry', 'What does it cache, and how does a change get out?'],
  lb: ['Load balancer', 'Entry', 'How does it choose a server and notice a dead one?'],
  gateway: ['API gateway', 'Entry', 'What does it check, so that the services do not have to?'],
  service: ['Service', 'Work', 'What is it responsible for, and what state does it keep?'],
  worker: ['Worker', 'Work', 'What work does it take, and what if it stops halfway?'],
  scheduler: ['Scheduler', 'Work', 'What does it start, and what if it starts it twice?'],
  sql: ['SQL database', 'Data', 'What does it hold, and which queries must be fast?'],
  nosql: ['NoSQL database', 'Data', 'What is the key, and why not a relational database?'],
  cache: ['Cache', 'Data', 'What is the key, how long does it live, and how old may it be?'],
  object: ['Object storage', 'Data', 'Which files, how large, and who may read them?'],
  search: ['Search index', 'Data', 'Which fields, and how does it follow the source of truth?'],
  queue: ['Message queue', 'Messages', 'What is one message, and what if it arrives twice?'],
  log: ['Event log', 'Messages', 'What is the key, how long is it kept, and who reads it?'],
};
export const kinds = Object.fromEntries(Object.entries(kindList).map(([id, [name, group, ask]]) => [id, { name, group, ask }]));
export const groups = [...new Set(Object.values(kinds).map(k => k.group))];

export const steps = [
  { id: 'requirements', name: 'Requirements', fields: [
    ['must', 'What it must do', 'Functional requirements: the few actions that matter most. One a line.'],
    ['how', 'How well it must do it', 'Non-functional requirements, with numbers: response time, availability, how old data may be, what may never be lost.'],
    ['out', 'What you leave out', 'Things a user might expect, that this design does not do.'],
    ['assume', 'Assumptions', 'What you had to decide because nobody told you. Say what changes if you are wrong.']] },
  { id: 'estimates', name: 'Estimates', fields: [
    ['traffic', 'Traffic', 'Requests per second, on average and at the peak, for reads and for writes. Show the arithmetic.'],
    ['size', 'Storage and bandwidth', 'Bytes for one item, times the items, times the copies, for as long as you keep them.'],
    ['decides', 'What the numbers decide', 'Does one database server carry the writes? Does the data fit in memory? Which part must be spread out?']] },
  { id: 'interface', name: 'API and data', fields: [
    ['api', 'API', 'For each main action: method and path, what goes in, what comes out, and what a retry does.'],
    ['data', 'Data model', 'Tables or key patterns. For each, the queries it answers and the index or key they use.']] },
  { id: 'diagram', name: 'Diagram', fields: [] },
  { id: 'decisions', name: 'Decisions', fields: [] },
  { id: 'failures', name: 'Failures', fields: [
    ['breaks', 'What breaks, and what users see', 'Take the components one at a time. It stops, it is slow, it answers wrongly.'],
    ['growth', 'What gives way first when traffic grows tenfold', 'Name the bottleneck, the next step you would take, and what that step costs.'],
    ['security', 'Security', 'Who may do what, what is worth stealing, and how you would notice abuse.']] },
  { id: 'review', name: 'Review', fields: [] },
];
export const decisionFields = [
  ['why', 'Why this', 'The requirement or number that it serves.'],
  ['other', 'What else you considered', 'A real alternative, and when it would be the better one.'],
  ['cost', 'What it costs', 'What becomes slower, harder, older or more expensive.'],
  ['redo', 'What would make you change it', 'A number or an event, not "if we grow".']];
const noteKeys = steps.flatMap(s => s.fields.map(f => f[0]));

// ---- data ----
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max = 20000) => (typeof v === 'string' ? v.slice(0, max) : '');
const list = (v, max) => (Array.isArray(v) ? v.filter(isObj).slice(0, max) : []);
const within = (v, lo, hi, other) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : other);
const isId = v => typeof v === 'string' && /^[a-z0-9]{1,24}$/.test(v);
const unique = items => { const seen = new Set(); return items.filter(x => isId(x.id) && !seen.has(x.id) && seen.add(x.id)); };
export const newId = () => Math.random().toString(36).slice(2, 10).padEnd(8, '0');

export const place = (x, y) => ({ x: within(x, 0, BOARD.w - CARD.w, 0), y: within(y, 0, BOARD.h - CARD.h, 0) });

/** A safe design from any parsed JSON, or null. Saved data and imported files both come through here. */
export function cleanDesign(raw) {
  if (!isObj(raw)) return null;
  const nodes = unique(list(raw.nodes, 200)).map(n => ({
    id: n.id, kind: Object.hasOwn(kinds, n.kind) ? n.kind : 'service', name: text(n.name, 60), job: text(n.job, 2000),
    copies: within(n.copies, 1, 9999, 1), ...place(n.x, n.y) }));
  const ids = new Set(nodes.map(n => n.id)), pairs = new Set();
  const links = unique(list(raw.links, 600)).filter(l => {
    const pair = `${l.from} ${l.to}`;
    return ids.has(l.from) && ids.has(l.to) && l.from !== l.to && !pairs.has(pair) && pairs.add(pair);
  }).map(l => ({ id: l.id, from: l.from, to: l.to, label: text(l.label, 60), later: l.later === true }));
  const notes = {};
  for (const k of noteKeys) if (isObj(raw.notes) && text(raw.notes[k])) notes[k] = text(raw.notes[k]);
  return {
    title: text(raw.title, 120), brief: typeof raw.brief === 'string' && /^[a-z0-9-]+$/.test(raw.brief) ? raw.brief : null,
    made: within(raw.made, 0, 1e14, 0), at: within(raw.at, 0, 1e14, 0), notes, nodes, links,
    decisions: unique(list(raw.decisions, 100)).map(d => ({ id: d.id, what: text(d.what, 300), ...Object.fromEntries(decisionFields.map(([k]) => [k, text(d[k])])) })),
  };
}
export function cleanDesigns(raw) {
  const out = {};
  for (const [id, d] of Object.entries(isObj(raw) ? raw : {})) { const c = isId(id) && cleanDesign(d); if (c) out[id] = c; }
  return out;
}
export const newDesign = (title, brief = null, now = Date.now()) => cleanDesign({ title, brief, made: now, at: now });

export const nameOf = n => n.name.trim() || kinds[n.kind].name;

/** The nearest free place at or after a wanted one: rows of cards, never on top of another card. */
export function freeSpot(nodes, x, y) {
  const stepX = CARD.w + 64, stepY = CARD.h + 60;
  for (let i = 0; i < 400; i++) {
    const p = place(x + Math.floor(i / 6) * stepX, y + (i % 6) * stepY);
    if (!nodes.some(n => Math.abs(n.x - p.x) < CARD.w + 20 && Math.abs(n.y - p.y) < CARD.h + 20)) return p;
  }
  return place(x, y);
}

/** Where the line between two cards leaves one and enters the other. A pair of opposite arrows is drawn apart. */
export function ends(a, b, pair = false) {
  const mid = n => ({ x: n.x + CARD.w / 2, y: n.y + CARD.h / 2 });
  const p = mid(a), q = mid(b), dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1;
  const off = pair ? 10 : 0, ox = (-dy / len) * off, oy = (dx / len) * off;
  // how far along the line, from 0 to 1, the edge of the card is, for a line shifted sideways by (ox, oy)
  const edge = (sx, sy, sox, soy) => Math.min(sx ? (CARD.w / 2 - Math.sign(sx) * sox) / Math.abs(sx) : Infinity, sy ? (CARD.h / 2 - Math.sign(sy) * soy) / Math.abs(sy) : Infinity);
  const t1 = edge(dx, dy, ox, oy), t2 = edge(-dx, -dy, ox, oy);
  const at = t => ({ x: p.x + ox + dx * t, y: p.y + oy + dy * t });
  return { from: at(t1), to: at(1 - t2), mid: at((t1 + 1 - t2) / 2) };
}

// ---- what depends on what ----
const stores = new Set(['sql', 'nosql', 'object', 'search', 'cache']);
const brokers = new Set(['queue', 'log']);
const code = new Set(['gateway', 'service', 'worker', 'scheduler']);
const byId = d => new Map(d.nodes.map(n => [n.id, n]));

/**
 * What stops when every copy of one component stops. `down` waits for its answer, directly or through others.
 * `slower` only loses a cache. `waiting` is joined to it by "later" arrows: its work is delayed, not refused.
 */
export function impact(d, id) {
  const nodes = byId(d), down = new Set(), slower = new Set(), waiting = new Set();
  const todo = [id];
  while (todo.length) {
    const at = todo.pop();
    for (const l of d.links) {
      if (l.to !== at || l.later || l.from === id || down.has(l.from)) continue;
      if (nodes.get(at).kind === 'cache') { slower.add(l.from); continue; }
      down.add(l.from);
      todo.push(l.from);
    }
  }
  for (const x of [id, ...down]) for (const l of d.links) if (l.later) { if (l.from === x) waiting.add(l.to); if (l.to === x) waiting.add(l.from); }
  const only = (set, ...others) => [...set].filter(x => x !== id && !others.some(o => o.has(x)));
  return { down: [...down], slower: only(slower, down), waiting: only(waiting, down, slower) };
}

/** Everything reached from the clients through arrows that wait for an answer. */
function onRequestPath(d) {
  const seen = new Set(d.nodes.filter(n => n.kind === 'client').map(n => n.id));
  for (const id of seen) for (const l of d.links) if (l.from === id && !l.later) seen.add(l.to); // a Set also visits what is added on the way
  return seen;
}

/** A loop of calls that wait for each other, as a list of ids, or null. Also the longest chain of waiting calls. */
function chains(d) {
  const next = new Map(d.nodes.map(n => [n.id, []]));
  for (const l of d.links) if (!l.later) next.get(l.from).push(l.to);
  const best = new Map(), path = [];
  let loop = null;
  const walk = id => {
    if (best.has(id)) return best.get(id);
    const i = path.indexOf(id);
    if (i >= 0) { loop ??= path.slice(i); return []; }
    path.push(id);
    let longest = [];
    for (const n of next.get(id)) { const p = walk(n); if (p.length > longest.length) longest = p; }
    path.pop();
    const r = [id, ...longest];
    best.set(id, r);
    return r;
  };
  let longest = [];
  for (const n of d.nodes) if (n.kind === 'client') { const p = walk(n.id); if (p.length > longest.length) longest = p; }
  for (const n of d.nodes) walk(n.id);
  return { loop, longest };
}

export const join = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
export const filled = (d, step) => (step.id === 'diagram' ? d.nodes.length > 0 : step.id === 'decisions' ? d.decisions.some(x => x.what.trim())
  : step.fields.length > 0 && step.fields.every(([k]) => d.notes[k]?.trim()));

/**
 * Reads the boxes, the arrows and the empty fields. It cannot judge an idea, so each finding is a question to answer, not a fault.
 * Each finding: { title, text, ids: components to look at, step, read: chapter slug }.
 */
export function review(d) {
  const out = [], nodes = byId(d), name = id => nodes.get(id) && nameOf(nodes.get(id));
  const add = (title, body, { ids = [], step = 'diagram', read = null } = {}) => out.push({ title, text: body, ids, step, read });
  const into = id => d.links.filter(l => l.to === id), from = id => d.links.filter(l => l.from === id);

  if (d.nodes.length) {
    const path = onRequestPath(d);
    if (!d.nodes.some(n => n.kind === 'client')) add('Nothing starts a request', 'There is no client in the diagram. Add who uses the system, then follow one request from there.', { read: 'what-is-system-design' });

    const alone = d.nodes.filter(n => !into(n.id).length && !from(n.id).length);
    if (alone.length && d.nodes.length > 1) add(`${join(alone.map(nameOf))}: not connected`, 'Draw what uses it, or remove it. A component that nothing needs is only cost.', { ids: alone.map(n => n.id) });

    // DNS, a CDN and object storage are normally bought as services that already run on many machines, so they are not counted.
    const single = d.nodes.filter(n => n.copies === 1 && path.has(n.id) && !['client', 'external', 'dns', 'cdn', 'object', 'cache'].includes(n.kind));
    for (const n of single) {
      const hit = impact(d, n.id).down.map(name);
      const fix = stores.has(n.kind) || brokers.has(n.kind) ? 'If you add a copy, say which writes can be lost when it takes over, and what starts the takeover.' : 'A second copy only helps if it keeps no state of its own, and if something sends requests around a dead one. If you rent it as a managed service that already runs several, set its copies to match.';
      add(`${nameOf(n)}: one copy on the path of a request`, `If it stops, no answer reaches ${join(hit)}. ${fix}`, { ids: [n.id], read: 'high-availability' });
    }
    for (const n of d.nodes.filter(n => n.kind === 'cache')) {
      const users = into(n.id).map(l => l.from);
      if (!users.length) continue;
      const behind = [n.id, ...users].some(u => from(u).some(l => l.to !== n.id && ['sql', 'nosql', 'object', 'search', 'service', 'external'].includes(nodes.get(l.to).kind)));
      if (!behind) add(`${nameOf(n)}: nothing behind it`, 'No arrow shows where the data comes from on a miss. A cache may drop any entry at any time, so it must not hold the only copy.', { ids: [n.id], read: 'caching-patterns' });
      else add(`${nameOf(n)}: can the source carry the load without it?`, 'After a restart the cache is empty, and every read goes to the store behind it. Compare your peak of reads with what that store can answer.', { ids: [n.id], step: 'failures', read: 'distributed-caching' });
    }

    for (const l of d.links) {
      const a = nodes.get(l.from), b = nodes.get(l.to);
      if (a.kind === 'client' && ['sql', 'nosql', 'cache', 'search', 'queue', 'log'].includes(b.kind))
        add(`${nameOf(a)} talks straight to ${nameOf(b)}`, 'A client is in the hands of the user. Something of yours should check who is asking and what they may do.', { ids: [a.id, b.id], read: 'security-basics' });
    }
    const spread = !d.nodes.some(n => n.kind === 'lb') && d.links.find(l => !l.later && ['service', 'gateway'].includes(nodes.get(l.to).kind) && nodes.get(l.to).copies > 1);
    if (spread) add('What spreads the requests?', `${name(spread.to)} has ${nodes.get(spread.to).copies} copies, and there is no load balancer in the diagram. Show what chooses a copy: a load balancer, a gateway that does it, or the caller itself through service discovery.`, { ids: [spread.from, spread.to], read: 'proxies-load-balancers' });

    for (const n of d.nodes.filter(n => brokers.has(n.kind))) {
      if (!into(n.id).length && from(n.id).length) add(`${nameOf(n)}: nothing writes to it`, 'Draw an arrow from whatever sends the messages.', { ids: [n.id], read: 'message-queues' });
      if (into(n.id).length && !from(n.id).length) add(`${nameOf(n)}: nothing reads from it`, 'Draw an arrow from it to the component that does the work. Without a reader it fills up.', { ids: [n.id], read: 'message-queues' });
      if (into(n.id).length && from(n.id).length) add(`${nameOf(n)}: the same message twice, or none at all`, 'Most brokers deliver again when a reader stops before it confirms. Say how the reader notices a repeat, and what makes sure that a change and its message are both saved.', { ids: [n.id], step: 'failures', read: 'delivery-idempotency' });
    }

    for (const n of d.nodes.filter(n => n.kind === 'sql' || n.kind === 'nosql')) {
      const users = into(n.id).map(l => nodes.get(l.from)).filter(u => u.kind === 'service');
      if (users.length > 1) add(`${nameOf(n)}: shared by ${join(users.map(nameOf))}`, 'Services that share tables cannot change them alone. Say who owns each table, or why sharing is right here.', { ids: [n.id, ...users.map(u => u.id)], read: 'service-data' });
    }

    const { loop, longest } = chains(d);
    if (loop) add('A loop of calls that wait', `${[...loop, loop[0]].map(name).join(' → ')}. If each waits for the next, one slow component can block them all. Turn one arrow into work done later, or move what they share.`, { ids: loop, read: 'async-communication' });
    const hops = longest.filter(id => code.has(nodes.get(id).kind));
    if (!loop && hops.length > 3) add(`${hops.length} components in a row must answer`, `${longest.map(name).join(' → ')}. Their times add up, and the request fails if any one of them does. At 99.9% each, ${hops.length} in a row give ${(100 * 0.999 ** hops.length).toFixed(2)}%.`, { ids: longest, read: 'reliability-basics' });

    const silent = d.nodes.filter(n => !n.job.trim() && n.kind !== 'client');
    if (silent.length) add(`${silent.length === d.nodes.length || silent.length > 4 ? `${silent.length} components` : join(silent.map(nameOf))}: no responsibility written`, 'Say in a sentence what each is responsible for. If you cannot, two may be one, or one may not be needed.', { ids: silent.map(n => n.id) });
  } else add('The diagram is empty', 'Start with a client and the first thing that answers it, then follow one request to where its data is kept.');

  if (!d.decisions.some(x => x.what.trim())) add('No decisions recorded', 'Write down the two or three choices that would be hardest to undo. The database is usually one.', { step: 'decisions', read: 'choosing-a-database' });
  for (const x of d.decisions) {
    if (!x.what.trim()) continue;
    const gaps = decisionFields.filter(([k]) => !x[k].trim()).map(f => `"${f[1]}"`);
    if (gaps.length) add(`Decision "${x.what.trim()}"`, `Not answered yet: ${join(gaps)}.`, { step: 'decisions' });
  }
  for (const s of steps) {
    const gaps = s.fields.filter(([k]) => !d.notes[k]?.trim()).map(f => `"${f[1]}"`);
    if (gaps.length) add(`${s.name}: ${gaps.length === s.fields.length ? 'not written' : 'unfinished'}`, `Still empty: ${join(gaps)}.`, { step: s.id, read: { requirements: 'requirements', estimates: 'estimation' }[s.id] ?? null });
  }
  return out;
}

// ---- export ----
export function toMarkdown(d, brief) {
  const safe = s => s.replace(/[\r\n]+/g, ' ').replaceAll('"', '#quot;').replace(/[<>|]/g, ' ');
  const line = s => s.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  const no = new Map(d.nodes.map((n, i) => [n.id, `n${i + 1}`]));
  const parts = [`# ${line(d.title) || 'Untitled design'}`];
  if (brief) parts.push(brief.ask);
  for (const s of steps) {
    const body = s.fields.filter(([k]) => d.notes[k]?.trim()).map(([k, name]) => `### ${name}\n\n${d.notes[k].trim()}`);
    if (s.id === 'diagram' && d.nodes.length) {
      body.push(['```mermaid', 'flowchart LR',
        ...d.nodes.map(n => `  ${no.get(n.id)}["${safe(nameOf(n))}${n.copies > 1 ? ` x${n.copies}` : ''}"]`),
        ...d.links.map(l => `  ${no.get(l.from)} ${l.later ? '-.->' : '-->'}${l.label.trim() ? `|"${safe(l.label.trim())}"|` : ''} ${no.get(l.to)}`), '```'].join('\n'));
      body.push('A solid arrow waits for an answer. A dotted arrow does not.');
      body.push(d.nodes.map(n => `- **${line(nameOf(n))}** (${kinds[n.kind].name}, ${n.copies === 1 ? '1 copy' : `${n.copies} copies`})${n.job.trim() ? `: ${line(n.job)}` : ''}`).join('\n'));
    }
    if (s.id === 'decisions') for (const x of d.decisions) if (x.what.trim())
      body.push([`### ${line(x.what)}`, ...decisionFields.filter(([k]) => x[k].trim()).map(([k, name]) => `**${name}.** ${x[k].trim()}`)].join('\n\n'));
    if (body.length) parts.push(`## ${s.name}`, ...body);
  }
  return parts.join('\n\n') + '\n';
}
