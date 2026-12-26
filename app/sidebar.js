import { parts, chapters, bySlug } from '../curriculum/curriculum.js';
import { h, icon, hidden, href } from './dom.js';
import { getState, statusOf } from './progress.js';

const words = { done: 'finished', locked: 'locked', unwritten: 'not written yet', open: '' };

export function buildSidebar(nav, { openSearch, setTheme, hide }) {
  const links = new Map();
  let partNo = 0;
  const groups = parts.map(p => {
    partNo++;
    const list = chapters.filter(c => c.part === partNo);
    const tally = h('span', { class: 'tally' });
    const items = list.map(c => {
      const mark = h('span', { class: 'mark' });
      const a = h('a', { href: href(c.slug) }, h('span', { class: 'num' }, c.number), h('span', { class: 'name' }, c.title), mark);
      links.set(c.slug, { a, mark, c });
      return h('li', {}, a);
    });
    const el = h('details', {}, h('summary', {}, icon('chevron'), h('span', { class: 'name' }, p.title), tally), h('ol', {}, items));
    return { el, tally, list };
  });

  const themeBtn = h('button', { type: 'button', class: 'side-btn', onclick: () => setTheme(getState().theme === 'light' ? 'dark' : 'light') });
  const home = h('a', { class: 'side-btn', href: '#/' }, 'Dashboard');
  const designs = h('a', { class: 'side-btn', href: '#/design' }, 'Designs');
  const scroller = h('div', { class: 'side-scroll' }, groups.map(g => g.el));
  nav.append(
    h('div', { class: 'side-head' },
      h('div', { class: 'side-top' },
        h('a', { class: 'brand', href: '#/' }, 'System Design Academy'),
        h('button', { type: 'button', class: 'icon-btn', id: 'side-hide', 'aria-label': 'Hide chapters', title: 'Hide chapters', onclick: hide }, icon('panel'))),
      h('button', { type: 'button', class: 'search-open', onclick: openSearch }, icon('search'), h('span', {}, 'Search'), h('kbd', {}, 'Ctrl K'))),
    scroller,
    h('div', { class: 'side-foot' }, home, designs, themeBtn));

  function refresh() {
    const state = getState();
    for (const { a, mark, c } of links.values()) {
      const s = statusOf(c, state);
      a.dataset.status = s;
      mark.replaceChildren(...(s === 'done' ? [icon('check')] : s === 'locked' ? [icon('lock')] : []), ...(words[s] ? [hidden(words[s])] : []));
    }
    for (const g of groups) {
      const done = g.list.filter(c => statusOf(c, state) === 'done').length;
      g.tally.replaceChildren(`${done}/${g.list.length}`, hidden(' finished'));
      g.el.classList.toggle('complete', done === g.list.length);
    }
    const light = state.theme === 'light';
    themeBtn.replaceChildren(icon(light ? 'moon' : 'sun'), light ? 'Dark theme' : 'Light theme');
  }

  let current = '';
  function reveal() {
    const a = links.get(current)?.a;
    if (!a) return;
    const box = scroller.getBoundingClientRect(), r = a.getBoundingClientRect();
    if (r.top < box.top + 40 || r.bottom > box.bottom - 40) scroller.scrollTop += r.top - box.top - box.height / 3;
  }
  function setCurrent(slug, inDesigns = false) {
    links.get(current)?.a.removeAttribute('aria-current');
    home.toggleAttribute('aria-current', !slug && !inDesigns);
    designs.toggleAttribute('aria-current', inDesigns);
    current = slug;
    const open = slug || getState().current || chapters[0].slug;
    const part = bySlug[open]?.part ?? 1;
    groups[part - 1].el.open = true;
    links.get(slug)?.a.setAttribute('aria-current', 'page');
    reveal();
  }
  refresh();
  return { refresh, setCurrent, reveal };
}
