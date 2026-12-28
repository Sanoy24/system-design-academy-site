import { parts, chapters, bySlug } from '../curriculum/curriculum.js';
import { h, icon, hidden, href } from './dom.js';
import { getState, statusOf } from './progress.js';

const words = { done: 'finished', locked: 'locked', unwritten: 'not written yet', open: '' };

export function buildSidebar(nav) {
  const links = new Map();
  let current = '';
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
  // The foot: how far into this chapter, and how much of the course. It leads to the Progress page.
  const row = name => { const bar = h('span', {}), value = h('span', { class: 'figure' }); return { bar, value, el: h('div', {}, h('div', { class: 'side-foot-row' }, h('span', {}, name), value), h('div', { class: 'meter', 'aria-hidden': 'true' }, bar)) }; };
  const reading = row('This chapter'), course = row('Whole course');
  reading.el.className = 'side-reading';
  const foot = h('a', { class: 'side-foot', href: href('progress') }, reading.el, course.el);
  let share = 0, showReading = false;
  function setReading(x = share) {
    share = x;
    const done = !!getState().chapters[current]?.done;
    reading.el.hidden = !showReading;
    reading.el.classList.toggle('done', done);
    reading.value.textContent = done ? 'Finished' : `${Math.round(100 * share)}% read`;
    reading.bar.style.width = `${done ? 100 : 100 * share}%`;
  }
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
    const done = chapters.filter(c => statusOf(c, state) === 'done').length;
    course.value.textContent = `${done} of ${chapters.length} finished`;
    course.bar.style.width = `${100 * done / chapters.length}%`;
    setReading();
  }

  let currentPart = null;
  function reveal() {
    const a = links.get(current)?.a;
    if (!a) return;
    const box = scroller.getBoundingClientRect(), r = a.getBoundingClientRect();
    if (r.top < box.top + 40 || r.bottom > box.bottom - 40) scroller.scrollTop += r.top - box.top - box.height / 3;
  }
  // `isText`: the page is the chapter itself, not its lab, so the share that was read can be shown.
  function setCurrent(slug, isText = true) {
    links.get(current)?.a.removeAttribute('aria-current');
    current = slug;
    showReading = !!slug && isText;
    setReading(0);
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
  return { refresh, setCurrent, setReading, reveal };
}
