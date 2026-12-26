// The top of the home page: a live system behind the headline. Scrolling dives into it and follows one request.
import { chapters, parts, bySlug } from '../curriculum/curriculum.js';
import { h, href } from './dom.js';
import { createView } from './system-view.js';
import { LENGTH, TOTAL_MS, stopAt } from './ride.js';

const STORY = [
  { id: 'tap', title: 'Someone opens a page', text: 'One tap sends one request. Time slows down here, so you can ride along with it.', slug: 'http' },
  { id: 'balancer', title: 'Which server is free?', text: 'Four servers can do this job. The load balancer picks one that isn’t busy: Server 2.', slug: 'proxies-load-balancers' },
  { id: 'crash', title: 'Server 2 dies', text: 'The connection fails. The load balancer still has the request, so it picks another server. The visitor never finds out.', slug: 'containing-failure' },
  { id: 'server', title: 'Server 3 takes over', text: 'It works out who is asking and what the page needs. The data itself is kept somewhere else.', slug: 'inside-a-server' },
  { id: 'miss', title: 'Has anyone asked this before?', text: 'The cache keeps recent answers in memory. This one isn’t there, so the request has to go further.', slug: 'caching-basics' },
  { id: 'database', title: 'The slowest stop', text: 'The database finds the right rows and reads them from disk. The request spends more time here than at any other stop.', slug: 'indexing' },
  { id: 'copy', title: 'A copy stays behind', text: 'The next person who wants this page gets it from the cache, and the database has one job less.', slug: 'caching-patterns' },
  { id: 'home', title: 'The page opens', slug: 'latency-throughput' },
];
const n = x => x.toLocaleString('en');

/** Live counters, and buttons that disturb the system. */
function hud(view) {
  const cell = label => { const v = h('dd', {}, '0'); return { v, el: h('div', {}, h('dt', {}, label), v) }; };
  const ok = cell('Answered'), wait = cell('Waiting in line'), lost = cell('Lost');
  const say = h('span', { class: 'vh', role: 'status' });
  const act = (label, fn, text) => h('button', { type: 'button', class: 'btn', onclick: () => { fn(); say.textContent = text; } }, label);
  const disturb = [act('Break a server', () => view().breakOne(), 'One server is down. The others take its requests.'), act('Send a crowd', () => view().surge(), 'More visitors are arriving.')];
  const pause = h('button', { type: 'button', class: 'btn quiet', onclick: () => { view().paused = !view().paused; sync(); } });
  const sync = () => {
    pause.textContent = view().paused ? 'Play' : 'Pause';
    for (const b of disturb) b.disabled = view().paused;
  };
  return {
    el: h('div', { class: 'hud' }, h('dl', { 'aria-label': 'The simulated system' }, ok.el, wait.el, lost.el), h('div', { class: 'hud-actions' }, disturb, pause), say),
    sync,
    show(s) {
      ok.v.textContent = n(s.answered); wait.v.textContent = n(s.waiting); lost.v.textContent = n(s.lost);
      lost.el.classList.toggle('bad', s.lost > 0);
      wait.el.classList.toggle('busy', s.waiting > 10);
    },
  };
}

export function buildTour({ written, resume }) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches; // then the story is a plain list below the picture
  const canvas = h('canvas', { role: 'img', 'aria-label': 'A running system: visitors send requests through a load balancer to four servers, a cache and two databases.' });
  let view;
  const panel = hud(() => view);
  const first = chapters[0], starts = [];
  const start = () => { const a = h('a', { class: 'btn primary' }); starts.push(a); return a; };
  const setResume = r => {
    for (const a of starts) {
      a.textContent = r.started && r.chapter ? `Continue with chapter ${r.chapter.number}` : written ? 'Start chapter 1.1' : 'See chapter 1.1';
      a.setAttribute('href', r.started && r.chapter ? r.link : href(first.slug));
    }
  };
  const words = 'Learn to design systems that keep working'.split(' ');
  const text = h('div', { class: 'hero-text' },
    h('h1', { tabindex: '-1' }, words.flatMap((w, i) => [h('span', { class: 'word' }, h('span', { style: `--i:${i}` }, w)), ' '])),
    h('p', {}, 'This is a live simulation of one. Break a server and watch the others carry on.'),
    h('p', { class: 'actions' }, start(), !still && h('button', { type: 'button', class: 'btn', onclick: () => goTo('tap') }, 'Follow one request')),
    written < chapters.length && h('p', { class: 'aside' }, written ? `${written} of ${chapters.length} chapters are written so far.` : 'The course is still being written.'));
  const took = h('span');
  const beats = STORY.map(s => {
    const c = bySlug[s.slug];
    return { ...s, el: h('li', { class: 'beat', onfocusin: () => { if (!still && !shownNow(s.id)) goTo(s.id); } },
      h('h2', {}, s.title),
      h('p', {}, s.text ?? [`It took ${TOTAL_MS} milliseconds, from tap to page. `, took]),
      h('p', { class: 'aside' }, 'Covered in ', h('a', { href: href(s.slug) }, `${c.number} ${c.title}`))) };
  });
  const end = h('div', { class: 'ride-end' },
    h('h2', {}, 'Now do that all day'),
    h('p', {}, 'New requests never stop coming, and parts fail while they do. Go on, break one. By the end of this course you will be able to design systems that keep working anyway.'),
    h('p', { class: 'actions' }, start()));
  const ms = h('b', {}, '0');
  const clock = h('div', { class: 'ride-clock' }, h('p', {}, ms, ' ms'), h('p', { class: 'aside' }, 'on the request’s clock (example times)'),
    h('button', { type: 'button', class: 'btn quiet', onclick: () => goTo('end') }, 'Skip the story'));
  const stage = h('div', { class: 'stage' }, canvas, text, h('ol', { class: 'beats', 'aria-label': 'The journey of one request' }, beats.map(b => b.el)), end, clock, panel.el);
  const root = h('header', { class: still ? 'ride still' : 'ride', style: still ? null : `--screens:${LENGTH + 1}` }, stage);
  setResume(resume);

  let near = () => 0, left = 0;
  const shownNow = id => near(id) > 0.5;
  const range = () => root.offsetHeight - stage.offsetHeight;
  const under = () => parseFloat(getComputedStyle(stage).top) || 0; // the bar the stage sticks below
  function goTo(id) { scrollTo({ top: root.getBoundingClientRect().top + scrollY - bar + stopAt(id) / LENGTH * range(), behavior: 'smooth' }); }
  let bar = 0;
  /** Moves an element with the world, and fades it. */
  const place = (el, a, x, y) => {
    el.style.opacity = a;
    el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    el.classList.toggle('off', a < 0.5);
  };
  function onRide(r, shift) {
    if (still) return;
    near = r.near;
    if (r.left < 0.15) left = performance.now(); // when the visitor set off
    const gone = r.near('start'), done = r.near('end');
    place(text, gone, 0, -Math.min(1, r.left) * stage.offsetHeight * 0.45);
    place(end, done, 0, (1 - done) * 60);
    for (const b of beats) {
      const a = r.near(b.id);
      if (!a && b.el.style.opacity === '0') continue;
      place(b.el, a, ...(a ? shift(r.lookAt(b.id)) : [0, 0]));
    }
    place(clock, Math.max(0, r.slow * 2 - 1), 0, 0);
    place(panel.el, Math.max(0, 1 - r.slow * 4), 0, 0);
    ms.textContent = Math.round(r.ms);
    clock.classList.toggle('answered', r.back.length > 0);
    if (r.near('home') && !took.textContent) {
      const s = Math.round((performance.now() - left) / 1000);
      if (s >= 10) took.textContent = `You took ${s} seconds to follow it.`;
    }
    if (gone) took.textContent = '';
  }
  view = createView(canvas, {
    onStats: panel.show, onRide,
    scrolled() {
      if (still || !range()) return 0;
      bar ||= under();
      return Math.max(0, Math.min(1, (bar - root.getBoundingClientRect().top) / range())) * LENGTH;
    },
    // Beside the text on wide screens, below it on narrow ones.
    region(w, h) {
      if (w >= 900) return { x: w * 0.45, y: h * 0.1, w: w * 0.52, h: h * 0.72 };
      const y = text.offsetTop + text.offsetHeight + 8;
      return { x: w * 0.04, y, w: w * 0.92, h: Math.max(150, h - y - 125) };
    },
  });
  panel.sync();
  return { root, setResume, destroy: view.destroy };
}

export const promise = `${chapters.length} chapters in ${parts.length} parts, each building on the ones before it. Choose any chapter to light up the path to it.`;
