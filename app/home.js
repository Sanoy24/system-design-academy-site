// The first-visit opening: a live system behind the headline, then its story told while scrolling.
import { chapters, parts, bySlug } from '../curriculum/curriculum.js';
import { h, href } from './dom.js';
import { createView } from './system-view.js';

const STEPS = [
  { scene: 'one', title: 'It starts with one server', text: 'A few visitors, one server, one database. Every request gets an answer, and nobody has to think about design.', slug: 'what-is-system-design' },
  { scene: 'crowd', title: 'Then people show up', text: 'Requests arrive faster than the server can finish them, so they wait in line. When the line is full, new ones are lost.', slug: 'latency-throughput' },
  { scene: 'scale', title: 'You add servers. The line moves.', text: 'A load balancer shares the work between four servers. Now they all ask the same database, and the line forms there instead.', slug: 'proxies-load-balancers' },
  { scene: 'cache', title: 'You stop asking the same question', text: 'A cache remembers recent answers. Here it handles four requests out of five, so the database can breathe.', slug: 'caching-basics' },
  { scene: 'failure', title: 'Then something breaks', text: 'A server dies. The load balancer sends its requests to the others, shown in amber, and every visitor still gets an answer.', slug: 'containing-failure' },
];
const n = x => x.toLocaleString('en');

function hud(view) {
  const cell = label => { const v = h('dd', {}, '0'); return { v, el: h('div', {}, h('dt', {}, label), v) }; };
  const ok = cell('Answered'), wait = cell('Waiting in line'), lost = cell('Lost');
  lost.el.className = 'lost';
  const say = h('span', { class: 'vh', role: 'status' });
  const act = (label, fn, text) => h('button', { type: 'button', class: 'btn', onclick: () => { fn(); say.textContent = text; } }, label);
  const breakBtn = act('Break a server', () => view().breakOne(), 'One server is down. The others take its requests.');
  const surgeBtn = act('Send a crowd', () => view().surge(), 'More visitors are arriving.');
  const pause = h('button', { type: 'button', class: 'btn quiet', onclick: () => { view().paused = !view().paused; sync(); } });
  const sync = () => {
    const p = view().paused;
    pause.textContent = p ? 'Play' : 'Pause';
    breakBtn.disabled = surgeBtn.disabled = p;
  };
  return {
    el: h('div', { class: 'hud' }, h('dl', { 'aria-label': 'The simulated system' }, ok.el, wait.el, lost.el), h('div', { class: 'hud-actions' }, breakBtn, surgeBtn, pause), say),
    sync,
    show(s) {
      ok.v.textContent = n(s.answered); wait.v.textContent = n(s.waiting); lost.v.textContent = n(s.lost);
      lost.el.classList.toggle('bad', s.lost > 0);
      wait.el.classList.toggle('busy', s.waiting > 10);
    },
    scene(name) { breakBtn.hidden = !['full', 'failure', 'cache', 'scale'].includes(name); },
  };
}

const stage = () => h('canvas', { role: 'img', 'aria-label': 'A running system: visitors send requests through a load balancer to four servers, a cache and two databases.' });

/** Title, call to action, and the scrolling story. */
export function buildTour({ written }) {
  const canvas = stage();
  let view;
  const panel = hud(() => view);
  const first = chapters[0];
  const words = 'Learn to design systems that keep working'.split(' ');
  const hero = h('header', { class: 'step hero', 'data-scene': 'full' }, h('div', { class: 'step-text' },
    h('h1', { tabindex: '-1' }, words.flatMap((w, i) => [h('span', { class: 'word' }, h('span', { style: `--i:${i}` }, w)), ' '])),
    h('p', {}, 'This is a live simulation of one. Break a server and watch the others carry on.'),
    h('p', { class: 'actions' }, h('a', { class: 'btn primary', href: href(first.slug) }, written ? 'Start chapter 1.1' : 'See chapter 1.1'),
      h('button', { type: 'button', class: 'btn', onclick: () => sections[1].scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' }) }, 'Watch it grow from one server')),
    written < chapters.length && h('p', { class: 'aside' }, written ? `${written} of ${chapters.length} chapters are written so far.` : 'The course is still being written.')));
  const sections = [hero, ...STEPS.map(s => {
    const c = bySlug[s.slug];
    return h('section', { class: 'step', 'data-scene': s.scene }, h('div', { class: 'step-text' }, h('h2', {}, s.title), h('p', {}, s.text),
      h('p', { class: 'aside' }, 'Covered in ', h('a', { href: href(s.slug) }, `${c.number} ${c.title}`))));
  })];
  const root = h('div', { class: 'tour' }, h('div', { class: 'stage' }, canvas, panel.el), h('div', { class: 'steps' }, sections));

  view = createView(canvas, {
    scene: 'full', onStats: panel.show,
    // Beside the text on wide screens. On narrow ones: below the headline, above the story cards.
    region(scene, w, h) {
      const left = scene === 'full' ? 0.45 : 0.4;
      if (w >= 900) return { x: w * left, y: h * 0.1, w: w * (0.97 - left), h: h * 0.72 };
      if (scene !== 'full') return { x: w * 0.04, y: h * 0.06, w: w * 0.92, h: h * 0.4 };
      const text = hero.firstChild, top = text.offsetTop + text.offsetHeight + 8;
      return { x: w * 0.04, y: top, w: w * 0.92, h: Math.max(150, h - top - 125) };
    },
  });
  panel.sync();
  panel.scene('full');
  hero.classList.add('on');
  const watch = new IntersectionObserver(entries => {
    for (const e of entries) {
      e.target.classList.toggle('on', e.isIntersecting);
      if (e.isIntersecting) { view.setScene(e.target.dataset.scene); panel.scene(e.target.dataset.scene); }
    }
  }, { rootMargin: '-50% 0px -50% 0px' });
  sections.forEach(s => watch.observe(s));
  return { root, destroy() { watch.disconnect(); view.destroy(); } };
}

/** For a returning learner: the same live system beside "Continue". */
export function buildBanner(lead) {
  const canvas = stage();
  const root = h('div', { class: 'banner' }, canvas, lead);
  const view = createView(canvas, { scene: 'full', region: (s, w, h) => (w >= 760 ? { x: w * 0.46, y: h * 0.06, w: w * 0.52, h: h * 0.88 } : { x: w * 0.03, y: h * 0.5, w: w * 0.94, h: h * 0.48 }) });
  return { root, destroy: view.destroy };
}

export const promise = `${chapters.length} chapters in ${parts.length} parts, each building on the ones before it. Choose any chapter to light up the path to it.`;
