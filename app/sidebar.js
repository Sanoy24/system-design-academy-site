// The course menu: a drawer over the page with a filter, a link to Progress, and every part and chapter.
import { parts, chapters, bySlug } from '../curriculum/curriculum.js';
import { h, icon, hidden, href, ring } from './dom.js';
import { go } from './routes.js';
import { search } from './search.js';
import { getState, statusOf } from './progress.js';

const words = { done: 'finished', locked: 'builds on chapters you have not finished', unwritten: 'not written yet', open: '' };

export function buildSidebar(nav, close) {
  const links = new Map();
  let current = '';
  const groups = parts.map((p, n) => {
    const list = chapters.filter(c => c.part === n + 1);
    const tally = h('span', { class: 'tally' });
    const items = list.map(c => {
      const mark = h('span', { class: 'mark' });
      const a = h('a', { href: href(c.slug) }, h('span', { class: 'num' }, c.number), h('span', { class: 'name' }, c.title.replace(/^Design: /, '')), mark);
      const li = h('li', {}, a);
      links.set(c.slug, { a, li, mark, c });
      return li;
    });
    const el = h('details', {}, h('summary', {}, h('span', { class: 'num' }, String(n + 1)), h('span', { class: 'name' }, p.title), tally, icon('chevron')), h('ol', {}, items));
    return { el, tally, list };
  });

  const summary = h('p', { class: 'side-sum' });
  const closeBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close the course menu', onclick: close }, icon('close'));
  const input = h('input', { type: 'text', placeholder: 'Search chapters', 'aria-label': 'Search chapters', autocomplete: 'off', spellcheck: 'false' });
  const none = h('p', { class: 'side-none', role: 'status' });
  const progress = h('a', { class: 'side-progress', href: href('progress') }, icon('progress'), 'Your progress');
  const scroller = h('div', { class: 'side-scroll' }, progress, groups.map(g => g.el), none);
  nav.append(h('div', { class: 'side-head' }, h('div', {}, h('p', { class: 'side-title' }, 'Course'), summary), closeBtn),
    h('div', { class: 'side-search' }, icon('search'), input), scroller);

  // While a word is typed, only matching chapters stay, and every part that has one is open.
  let openBefore = null;
  function filter() {
    const query = input.value.trim();
    const hits = query ? new Set(search(query, Infinity).map(x => x.chapter.slug)) : null;
    if (hits) openBefore ??= groups.map(g => g.el.open);
    for (const { li, c } of links.values()) li.hidden = !!hits && !hits.has(c.slug);
    groups.forEach((g, i) => {
      g.el.hidden = !!hits && !g.list.some(c => hits.has(c.slug));
      if (hits) g.el.open = true;
      else if (openBefore) g.el.open = openBefore[i];
    });
    if (!hits) openBefore = null;
    progress.hidden = !!hits;
    none.textContent = hits && !hits.size ? `Nothing matches “${query}”. Try a shorter word.` : '';
    scroller.scrollTop = 0;
  }
  input.addEventListener('input', filter);
  input.addEventListener('keydown', e => {
    const best = e.key === 'Enter' && search(input.value, 1)[0];
    if (!best) return;
    close();
    go(best.chapter.slug);
  });

  function refresh() {
    const state = getState();
    for (const { a, mark, c } of links.values()) {
      const s = statusOf(c, state), share = state.chapters[c.slug]?.share ?? 0;
      const key = `${s} ${share}`;
      if (mark.dataset.key === key) continue;
      mark.dataset.key = key;
      a.dataset.status = s;
      const said = s !== 'done' && share ? `${Math.round(100 * share)}% read` : words[s];
      mark.replaceChildren(ring(share, s === 'done'), ...(said ? [hidden(said)] : []));
    }
    for (const g of groups) {
      const done = g.list.filter(c => statusOf(c, state) === 'done').length;
      g.tally.replaceChildren(`${done}/${g.list.length}`, hidden(' finished'));
      g.el.classList.toggle('complete', done === g.list.length);
    }
    summary.textContent = `${chapters.filter(c => c.done).length} of ${chapters.length} chapters written · ${chapters.filter(c => statusOf(c, state) === 'done').length} finished`;
  }

  // Called when the drawer opens: a clean list, with the current chapter in sight.
  function reveal(focusSearch) {
    if (input.value) { input.value = ''; filter(); }
    (focusSearch ? input : closeBtn).focus({ preventScroll: true });
    const a = links.get(current)?.a;
    if (!a) return;
    const box = scroller.getBoundingClientRect(), r = a.getBoundingClientRect();
    if (r.top < box.top + 40 || r.bottom > box.bottom - 40) scroller.scrollTop += r.top - box.top - box.height / 3;
  }
  function setCurrent(slug) {
    links.get(current)?.a.removeAttribute('aria-current');
    current = slug;
    const open = slug || getState().current || chapters[0].slug;
    groups[(bySlug[open]?.part ?? 1) - 1].el.open = true;
    links.get(slug)?.a.setAttribute('aria-current', 'page');
  }
  refresh();
  return { refresh, setCurrent, reveal };
}
