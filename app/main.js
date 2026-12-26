// Shell: hash router, theme, mobile menu, search dialog.
// Routes: #/ (dashboard), #/slug, #/slug/heading-id, #/lab/id, #/lab/id/heading-id, #/design, #/design/id/step
import { bySlug, chapters } from '../curriculum/curriculum.js';
import { h, icon, toast } from './dom.js';
import { getState, update, onChange } from './progress.js';
import { buildSidebar } from './sidebar.js';
import { renderDashboard } from './dashboard.js';
import { renderChapter } from './chapter.js';
import { buildSearch } from './search-dialog.js';

const $ = id => document.getElementById(id);
const main = $('main'), side = $('sidebar'), scrim = $('scrim'), menu = $('menu');
const wide = matchMedia('(min-width: 1000px)');

// ---- theme ----
function setTheme(theme) {
  update(s => { s.theme = theme; });
}
function applyTheme(theme) {
  if (document.documentElement.dataset.theme === theme) return;
  document.documentElement.dataset.theme = theme;
  document.dispatchEvent(new CustomEvent('themechange'));
}

// ---- menu ----
// Compact: a top bar, and the chapter list as a drawer. Used on narrow screens and on the first-visit home page.
let landing = false;
const compact = () => landing || !wide.matches;
function setLanding(on) {
  landing = on;
  document.documentElement.toggleAttribute('data-landing', on);
  toggleMenu(false);
}
function toggleMenu(open) {
  document.documentElement.toggleAttribute('data-compact', compact());
  side.classList.toggle('open', open);
  scrim.hidden = !open;
  menu.setAttribute('aria-expanded', open);
  menu.setAttribute('aria-label', open ? 'Close all chapters' : 'All chapters');
  menu.replaceChildren(icon(open ? 'close' : 'menu'), h('span', { class: 'menu-word' }, open ? 'Close' : 'All chapters'));
  main.inert = open;
  side.inert = !open && compact();
  if (open) sidebar.reveal();
}

// ---- hiding the sidebar on a wide screen ----
function applySide(value) {
  const root = document.documentElement;
  if ((root.dataset.side ?? 'shown') === value) return;
  // The text wraps differently afterwards, so keep the block being read at the same height on the screen.
  const block = [...main.querySelectorAll('.prose > *, .dash > *')].find(el => el.getBoundingClientRect().bottom > 80);
  const before = block?.getBoundingClientRect().top;
  root.dataset.side = value;
  if (block && scrollY > 0) scrollBy({ top: block.getBoundingClientRect().top - before, behavior: 'instant' });
}
function setSide(value) {
  update(s => { s.side = value; });
  $(value === 'hidden' ? 'side-show' : 'side-hide').focus({ preventScroll: true });
}

const openSearch = buildSearch($('search'));
const sidebar = buildSidebar(side, { openSearch, setTheme, hide: () => setSide('hidden') });
$('side-show').append(icon('panel'));
$('side-show').addEventListener('click', () => { setSide('shown'); sidebar.reveal(); });
document.querySelector('.topbar [data-search]').append(icon('search'));
document.querySelector('.topbar [data-search]').addEventListener('click', openSearch);
menu.addEventListener('click', () => toggleMenu(!side.classList.contains('open')));
scrim.addEventListener('click', () => toggleMenu(false));
wide.addEventListener('change', () => toggleMenu(false));
toggleMenu(false);
$('skip').addEventListener('click', () => main.focus());

document.addEventListener('keydown', e => {
  const typing = e.target.closest?.('input, textarea, select, [contenteditable]');
  if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); openSearch(); }
  if (e.key === 'Escape' && side.classList.contains('open')) { toggleMenu(false); menu.focus(); }
});

// ---- router ----
let view = { slug: undefined, destroy() {}, refresh() {}, goTo() {} };
let first = true;

async function route() {
  let words = [];
  try { words = decodeURIComponent(location.hash.replace(/^#\/?/, '')).split('/'); } catch {}
  const lab = words[0] === 'lab' ? words[1] ?? '' : null;
  const design = words[0] === 'design' ? words[1] ?? '' : null;
  const [slug = '', at = ''] = lab !== null ? [`lab/${lab}`, words[2]] : design !== null ? [`design/${design}`, words[2]] : words;
  // a lab belongs to the chapter that lists it, and opens when that chapter is written
  const c = lab === null ? slug && Object.hasOwn(bySlug, slug) && bySlug[slug] : chapters.find(x => x.lab === lab && x.done);
  if (slug && !c && design === null) { toast(`That ${lab === null ? 'chapter' : 'lab'} does not exist.`); location.replace('#/'); return; }
  if (side.classList.contains('open')) toggleMenu(false);

  if (slug === view.slug) { view.goTo(at); return; }
  view.destroy();
  if (landing) setLanding(false);
  view = { slug, destroy() {}, refresh() {}, goTo() {} };
  const mine = view;
  document.title = c ? `${lab === null ? '' : 'Lab: '}${c.title} · System Design Academy` : 'System Design Academy';
  sidebar.setCurrent(c ? c.slug : '', design !== null);
  scrollTo(0, 0);
  // render functions fill `mine` and check alive() after each await, so a slow page cannot replace a newer one
  const ctx = { main, view: mine, alive: () => view === mine, at, setLanding };
  const moveFocus = !first;
  first = false;
  await (design !== null ? import('./workspace.js').then(m => (design ? m.renderDesign(design, ctx) : m.renderDesigns(ctx)))
    : lab !== null ? import('./lab.js').then(m => m.renderLab(c, ctx)) : c ? renderChapter(c, ctx) : renderDashboard(ctx));
  if (moveFocus && ctx.alive() && !at) main.querySelector('h1')?.focus({ preventScroll: true });
}

onChange(s => { applyTheme(s.theme); applySide(s.side); sidebar.refresh(); view.refresh(); });
applyTheme(getState().theme);
addEventListener('hashchange', route);
// Clicking a link to the address already open fires no hashchange, but should still scroll there.
document.addEventListener('click', e => { if (!e.defaultPrevented && e.target.closest?.('a')?.hash === location.hash && location.hash) route(); });
route();
