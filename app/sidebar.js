import { parts, chapters, bySlug } from '../curriculum/curriculum.js';
import { h, icon, hidden, href } from './dom.js';
import { getState, statusOf } from './progress.js';

const words = { done: 'finished', locked: 'locked', unwritten: 'not written yet', open: '' };

export function buildSidebar(nav) {
  const links = new Map();
  let partNo = 0;
  const groups = parts.map(p => {
    partNo++;
    const list = chapters.filter(c => c.part === partNo);
    const tally = h('span', { class: 'tally' });
    const items = list.map(c => {
      const mark = h('span', { class: 'mark' });
      const a = h('a', { href: href(c.slug) }, h('span', { class: 'num' }, c.number), h('span', { class: 'name' }, c.title.replace(/^Design: /, '')), mark);
      links.set(c.slug, { a, mark, c });
      return h('li', {}, a);
    });
    const el = h('details', {}, h('summary', {}, icon('chevron'), h('span', { class: 'name' }, p.title), tally), h('ol', {}, items));
    return { el, tally, list };
  });

  const scroller = h('div', { class: 'side-scroll' }, groups.map(g => g.el));
  // The foot leads to the Progress page.
  const bar = h('span', {}), percent = h('span', { class: 'figure' });
  const foot = h('a', { class: 'side-foot', href: href('progress') }, h('span', { class: 'side-foot-row' }, 'Your progress', percent), h('span', { class: 'meter', 'aria-hidden': 'true' }, bar));
  nav.append(h('p', { class: 'side-head' }, 'Course overview'), scroller, foot);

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
    const share = Math.round(100 * chapters.filter(c => statusOf(c, state) === 'done').length / chapters.length);
    percent.textContent = `${share}%`;
    bar.style.width = `${share}%`;
  }

  let current = '';
  let currentPart = null;
  function reveal() {
    const a = links.get(current)?.a;
    if (!a) return;
    const box = scroller.getBoundingClientRect(), r = a.getBoundingClientRect();
    if (r.top < box.top + 40 || r.bottom > box.bottom - 40) scroller.scrollTop += r.top - box.top - box.height / 3;
  }
  function setCurrent(slug) {
    links.get(current)?.a.removeAttribute('aria-current');
    current = slug;
    const open = slug || getState().current || chapters[0].slug;
    const part = bySlug[open]?.part ?? 1;
    groups[part - 1].el.open = true;
    currentPart?.classList.remove('here');
    currentPart = slug ? groups[part - 1].el : null;
    currentPart?.classList.add('here');
    links.get(slug)?.a.setAttribute('aria-current', 'page');
    reveal();
  }
  refresh();
  return { refresh, setCurrent, reveal };
}
