// The map page: the course as a transit map. Parts are lines, chapters are stations, and choosing one lights the route to it.
import { parts, chapters, bySlug } from '../curriculum/curriculum.js';
import { h, icon, href, plural, toast } from './dom.js';
import { getState, insights, statusOf } from './progress.js';
import { column, COLUMNS, opens, routeTo } from './course-map.js';

const words = { done: 'finished', locked: 'locked', unwritten: 'not written yet', open: 'ready to read' };
const PICKS = [['Uber', 'design-ride-sharing'], ['YouTube', 'design-video'], ['WhatsApp', 'design-messaging'], ['A payment gateway', 'design-payments'], ['A search engine', 'design-search-engine'], ['Raft', 'raft-paxos']];
const TRIP = 1.7; // seconds for the light to reach the destination
const lines = parts.map((p, i) => chapters.filter(c => c.part === i + 1).sort((a, b) => column[a.slug] - column[b.slug]));
const no = c => c.number.split('.')[1];

const svgEl = (tag, attrs) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

export function renderMap({ main, view, at }) {
  const info = insights(getState(), chapters);
  const stations = new Map();
  let goal = null, hover = null, spot = {}, tall = false;

  const svg = svgEl('svg', { 'aria-hidden': 'true' }), base = svgEl('g', { class: 'map-base' }), lit = svgEl('g', { class: 'map-lit' });
  svg.append(base, lit);
  const names = parts.map((p, i) => h('span', { class: 'map-line', id: `line-${i + 1}` }, h('b', {}, i + 1), h('span', {}, p.title)));
  const groups = lines.map((line, i) => h('div', { class: 'map-group', role: 'group', 'aria-labelledby': `line-${i + 1}` }, names[i], line.map(c => {
    const b = h('button', { type: 'button', class: 'station', tabindex: '-1', 'data-slug': c.slug }, h('span'));
    b.style.setProperty('--c', column[c.slug]);
    stations.set(c.slug, b);
    return b;
  })));
  const tip = h('div', { class: 'map-tip', 'aria-hidden': 'true' });
  const grid = h('div', { class: 'map-grid' }, svg, groups, tip);
  const trip = h('div', { class: 'trip', 'aria-live': 'polite' });
  const picks = PICKS.map(([name, slug]) => h('button', { type: 'button', 'data-pick': slug, onclick: () => choose(slug) }, name));
  const key = (kind, text) => h('li', {}, h('i', { class: 'station', 'data-status': kind }), text);
  const root = h('div', { class: 'map-page' },
    h('header', { class: 'map-head' },
      h('div', {},
        h('h1', { tabindex: '-1' }, 'Where do you want to go?'),
        h('p', { class: 'map-hint' }, `${chapters.length} chapters on ${parts.length} lines. Choose a station, and light runs along everything you need to get there.`),
        h('div', { class: 'picks', role: 'group', 'aria-label': 'Popular destinations' }, picks)),
      trip),
    grid,
    h('ul', { class: 'map-key' }, key('done', 'Finished'), key('open', 'Ready to read'), key('locked', 'Earlier chapters first'), key('unwritten', 'Not written yet')));

  // ---- places: lines run to the right on wide screens and down on phones ----
  function layout() {
    const w = grid.clientWidth;
    if (!w) return;
    tall = w < 760;
    const lane = tall ? w / parts.length : 44, step = tall ? 38 : w / COLUMNS;
    grid.classList.toggle('tall', tall);
    grid.style.height = `${tall ? COLUMNS * step + 24 : parts.length * lane}px`;
    svg.setAttribute('viewBox', `0 0 ${w} ${grid.clientHeight}`);
    spot = {};
    for (const c of chapters) {
      const a = (column[c.slug] + 0.5) * step, b = (c.part - 0.5) * lane;
      const p = (spot[c.slug] = tall ? { x: b, y: a + 24 } : { x: a, y: b + 9 });
      stations.get(c.slug).style.translate = `${p.x}px ${p.y}px`;
    }
    lines.forEach((line, i) => { const p = spot[line[0].slug]; names[i].style.translate = `${p.x}px ${p.y}px`; });
    base.replaceChildren(...lines.map((line, i) => {
      const a = spot[line[0].slug], b = spot[line.at(-1).slug];
      const el = svgEl('path', { d: `M${a.x} ${a.y}L${b.x} ${b.y}`, pathLength: 1 });
      el.style.setProperty('--c', column[line[0].slug]);
      return el;
    }));
    if (goal) drawRoute();
    showTip();
  }
  const curve = (a, b) => {
    if (tall) { const m = (b.y - a.y) / 2; return `M${a.x} ${a.y}C${a.x} ${a.y + m} ${b.x} ${b.y - m} ${b.x} ${b.y}`; }
    const m = (b.x - a.x) / 2;
    return `M${a.x} ${a.y}C${a.x + m} ${a.y} ${b.x - m} ${b.y} ${b.x} ${b.y}`;
  };
  function drawRoute() {
    const unit = TRIP / Math.max(1, column[goal]);
    lit.replaceChildren(...routeTo(goal).links.flatMap(([from, to]) => {
      const d = curve(spot[from], spot[to]);
      const make = cls => {
        const el = svgEl('path', { d, class: cls, pathLength: 1 });
        el.style.setProperty('--d', `${column[from] * unit}s`);
        el.style.setProperty('--t', `${(column[to] - column[from]) * unit}s`);
        return el;
      };
      return [make('halo'), make('way'), make('spark')];
    }));
  }

  // ---- the destination ----
  function choose(slug) {
    if (slug === goal) return;
    const first = !goal;
    goal = slug;
    const { stops } = routeTo(slug), on = new Set(stops.map(c => c.slug)), unit = TRIP / Math.max(1, column[slug]);
    grid.classList.remove('run');
    for (const [s, el] of stations) {
      el.classList.toggle('on', on.has(s) && s !== slug);
      el.classList.toggle('goal', s === slug);
      el.style.setProperty('--d', `${column[s] * unit}s`);
      el.setAttribute('aria-pressed', s === slug);
      el.tabIndex = s === slug ? 0 : -1;
    }
    names.forEach((el, i) => el.classList.toggle('on', stops.some(c => c.part === i + 1)));
    picks.forEach(b => b.setAttribute('aria-pressed', b.dataset.pick === slug));
    grid.style.setProperty('--wait', first ? '.9s' : '0s'); // the first route starts when the map has appeared
    grid.style.setProperty('--trip', `${TRIP}s`);
    void grid.offsetWidth; // restarts the animations
    grid.classList.add('run');
    if (spot[slug]) drawRoute();
    showTrip();
    showTip();
  }
  function showTrip() {
    const state = getState(), c = bySlug[goal], { stops } = routeTo(goal), way = stops.filter(x => x !== c);
    const done = stops.filter(x => statusOf(x, state) === 'done').length, status = statusOf(c, state), after = opens(goal);
    const next = stops.find(x => statusOf(x, state) === 'open');
    trip.replaceChildren(
      h('p', { class: 'aside' }, `Part ${c.part}: ${parts[c.part - 1].title}`),
      h('h2', {}, h('span', { class: 'num' }, c.number), ' ', c.title),
      h('p', { class: 'trip-count' }, h('b', {}, done), ` of ${plural(stops.length, 'chapter')} finished`),
      h('span', { class: 'meter' }, h('span', { style: `width:${done / stops.length * 100}%` })),
      h('p', { class: 'aside' }, status === 'done' ? 'You have been here.' : status === 'unwritten' ? 'This chapter is not written yet, but you can set off now.' : way.length ? `${plural(way.length, 'chapter')} on the way.` : 'The journey starts here.', after ? ` It leads on to ${plural(after, 'later chapter')}.` : ''),
      h('p', { class: 'actions' },
        next && h('a', { class: 'btn primary', href: href(next.slug, state.chapters[next.slug]?.at) }, next === c ? 'Read this chapter' : `${done ? 'Next stop' : 'First stop'}: ${next.number} ${next.title}`),
        status === 'done' && h('a', { class: 'btn', href: href(goal) }, 'Read it again')));
  }
  function showTip() {
    const slug = hover ?? goal, p = spot[slug];
    if (!p) return;
    const c = bySlug[slug], state = getState();
    tip.replaceChildren(h('b', {}, `${c.number} ${c.title}`), h('span', {}, tall ? `Part ${c.part}, ${words[statusOf(c, state)]}` : slug === state.current ? 'You are here' : words[statusOf(c, state)].replace(/^./, x => x.toUpperCase())));
    tip.classList.toggle('early', !hover); // the destination's own label appears when the light arrives
    const w = grid.clientWidth, half = tip.offsetWidth / 2, below = p.y < tip.offsetHeight + 24;
    tip.style.translate = `${Math.max(half, Math.min(w - half, p.x))}px ${p.y + (below ? 22 : -22)}px`;
    tip.classList.toggle('below', below);
  }

  // ---- input ----
  const at_ = e => e.target.closest?.('button.station')?.dataset.slug ?? null;
  const point = slug => { if (slug !== hover) { hover = slug; showTip(); } };
  function pick(slug) {
    choose(slug);
    history.replaceState(null, '', href('map', slug)); // the address can be shared
  }
  picks.forEach(b => b.addEventListener('click', () => history.replaceState(null, '', href('map', b.dataset.pick))));
  grid.addEventListener('pointerover', e => { if (e.pointerType === 'mouse') point(at_(e)); });
  grid.addEventListener('pointerleave', () => point(null));
  grid.addEventListener('focusin', e => point(at_(e)));
  grid.addEventListener('focusout', () => point(null));
  grid.addEventListener('click', e => { const s = at_(e); if (s) { hover = null; pick(s); } });
  grid.addEventListener('keydown', e => {
    const c = bySlug[at_(e)];
    if (!c) return;
    const line = lines[c.part - 1], i = line.indexOf(c);
    const near = l => l && [...l].sort((a, b) => Math.abs(column[a.slug] - column[c.slug]) - Math.abs(column[b.slug] - column[c.slug]))[0];
    const [fwd, back, over, up] = tall ? ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'] : ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'];
    const to = { [fwd]: line[i + 1], [back]: line[i - 1], [over]: near(lines[c.part]), [up]: near(lines[c.part - 2]), Home: line[0], End: line.at(-1) }[e.key];
    if (to) stations.get(to.slug).focus();
    if (to || e.key.startsWith('Arrow')) e.preventDefault();
  });

  view.refresh = () => {
    const state = getState(), here = bySlug[state.current] ? state.current : info.next?.slug;
    for (const [slug, el] of stations) {
      const c = bySlug[slug], s = statusOf(c, state);
      el.dataset.status = s;
      el.classList.toggle('here', slug === here);
      el.firstChild.replaceChildren(s === 'done' ? icon('check') : no(c));
      el.setAttribute('aria-label', `${c.number} ${c.title}, ${words[s]}${slug === here ? ', you are here' : ''}`);
    }
    if (goal) { showTrip(); showTip(); }
  };
  view.goTo = slug => {
    if (slug && !Object.hasOwn(bySlug, slug)) { toast('That chapter does not exist.'); slug = ''; }
    choose(slug || goal || PICKS[0][1]);
  };
  view.refresh();
  main.replaceChildren(root);
  layout();
  view.goTo(at);
  const size = new ResizeObserver(layout);
  size.observe(grid);
  view.destroy = () => size.disconnect();
}
