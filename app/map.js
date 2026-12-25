// Curriculum map: one cell per chapter. Selecting a cell lights everything it builds on.
import { parts, chapters, bySlug } from '../curriculum/curriculum.js';
import { h, icon, hidden, href, plural } from './dom.js';
import { getState, statusOf } from './progress.js';

const words = { done: 'Finished', locked: 'Locked: earlier chapters come first', unwritten: 'Not written yet', open: 'Ready to read' };

/** Every direct and indirect prerequisite. */
export function ancestors(slug, found = new Set()) {
  for (const n of bySlug[slug].needs) if (!found.has(n)) { found.add(n); ancestors(n, found); }
  return found;
}

export function buildMap(startSlug, hint) {
  const cells = new Map();
  let selected = null;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'map-lines');
  svg.setAttribute('aria-hidden', 'true');

  const rows = parts.map((p, i) => h('div', { class: 'map-row' },
    h('span', { class: 'map-part', id: `part-${i + 1}` }, h('span', { class: 'num' }, i + 1), p.title),
    h('span', { class: 'map-cells', role: 'group', 'aria-labelledby': `part-${i + 1}` },
      chapters.filter(c => c.part === i + 1).map(c => {
        const a = h('a', { class: 'cell', href: href(c.slug), tabindex: '-1' }, h('span', { 'aria-hidden': 'true' }, c.number.split('.')[1]), hidden(`${c.number} ${c.title}`));
        a.dataset.slug = c.slug;
        cells.set(c.slug, a);
        return a;
      }))));
  const grid = h('div', { class: 'map-grid' }, svg, rows);
  const info = h('div', { class: 'map-info' });
  const root = h('section', { class: 'map', 'aria-labelledby': 'map-title' },
    h('h2', { id: 'map-title' }, 'How the course fits together'),
    h('p', { class: 'map-hint' }, hint ?? 'Every chapter builds on earlier ones. Choose any chapter to light up the path to it.'), info, grid);

  function drawLines() {
    const box = grid.getBoundingClientRect();
    if (!box.width || !selected) return;
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    const mid = slug => { const r = cells.get(slug).getBoundingClientRect(); return { x: r.left - box.left + r.width / 2, top: r.top - box.top, bottom: r.bottom - box.top, y: r.top - box.top + r.height / 2, r: r.width / 2 }; };
    const to = mid(selected);
    const arc = grid.querySelector('.map-row').clientHeight > 50 ? 8 : 18; // stacked rows leave less room above
    svg.replaceChildren(...bySlug[selected].needs.map(n => {
      const from = mid(n);
      const path = document.createElementNS(svg.namespaceURI, 'path');
      const same = Math.abs(from.y - to.y) < 4;
      const dy = (to.top - from.bottom) / 2;
      path.setAttribute('d', same
        ? `M${from.x} ${from.top} C${from.x} ${from.top - arc} ${to.x} ${to.top - arc} ${to.x} ${to.top}`
        : `M${from.x} ${from.bottom} C${from.x} ${from.bottom + dy} ${to.x} ${to.top - dy} ${to.x} ${to.top}`);
      path.setAttribute('pathLength', '1');
      return path;
    }));
  }

  function select(slug) {
    if (slug === selected) return;
    if (selected) cells.get(selected).tabIndex = -1;
    selected = slug;
    cells.get(slug).tabIndex = 0;
    const c = bySlug[slug], path = ancestors(slug), order = chapters.filter(x => path.has(x.slug)).map(x => x.slug), direct = new Set(c.needs);
    for (const [s, el] of cells) {
      el.style.setProperty('--o', path.size ? order.indexOf(s) / path.size : 0); // the path lights up in reading order
      el.classList.toggle('selected', s === slug);
      el.classList.toggle('direct', direct.has(s));
      el.classList.toggle('path', path.has(s) && !direct.has(s));
    }
    info.replaceChildren(
      h('p', { class: 'map-name' }, h('a', { href: href(slug) }, h('span', { class: 'num' }, c.number), ' ', c.title)),
      h('p', { class: 'map-note' }, path.size ? `Builds on ${plural(path.size, 'earlier chapter')}. ` : 'Needs nothing before it. ', words[statusOf(c, getState())] + '.'));
    drawLines();
  }

  // Mouse: hover selects, click opens. Touch: the first tap selects, the second opens.
  let touch = false, wasSelected = false;
  grid.addEventListener('pointerover', e => { const a = e.target.closest('.cell'); if (a && e.pointerType === 'mouse') select(a.dataset.slug); });
  grid.addEventListener('pointerdown', e => { touch = e.pointerType !== 'mouse'; wasSelected = e.target.closest('.cell')?.dataset.slug === selected; });
  grid.addEventListener('click', e => {
    const a = e.target.closest('.cell');
    if (a && touch && !wasSelected) { e.preventDefault(); select(a.dataset.slug); }
    touch = false;
  });
  grid.addEventListener('focusin', e => { const a = e.target.closest('.cell'); if (a && !touch) select(a.dataset.slug); });
  grid.addEventListener('keydown', e => {
    const c = bySlug[selected], row = chapters.filter(x => x.part === c.part), col = row.indexOf(c);
    const i = chapters.indexOf(c);
    const at = part => { const r = chapters.filter(x => x.part === part); return r[Math.min(col, r.length - 1)]; };
    const next = { ArrowRight: chapters[i + 1], ArrowLeft: chapters[i - 1], ArrowDown: at(c.part + 1), ArrowUp: at(c.part - 1), Home: row[0], End: row.at(-1) }[e.key];
    if (next) cells.get(next.slug).focus();
    if (next || e.key.startsWith('Arrow')) e.preventDefault();
  });

  function refresh() {
    const state = getState();
    for (const [slug, el] of cells) {
      const s = statusOf(bySlug[slug], state);
      el.dataset.status = s;
      el.classList.toggle('here', slug === state.current);
      el.firstChild.replaceChildren(s === 'done' ? icon('check') : bySlug[slug].number.split('.')[1]);
    }
  }
  refresh();
  select(startSlug);
  // The first path waits until the map is on screen, then lights up slowly.
  root.classList.add('waiting');
  const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { root.classList.replace('waiting', 'opening'); seen.disconnect(); } }, { threshold: 0.35 });
  seen.observe(grid);
  grid.addEventListener('pointerover', () => root.classList.remove('waiting', 'opening'), { once: true });
  const ro = new ResizeObserver(drawLines);
  ro.observe(grid);
  return { root, refresh, destroy: () => { ro.disconnect(); seen.disconnect(); } };
}
