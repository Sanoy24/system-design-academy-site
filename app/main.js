// Shell: hash router, navbar, theme, chapter list, search dialog.
// Routes: #/ (home), #/map, #/map/slug, #/progress, #/slug, #/slug/heading-id, #/lab/id, #/lab/id/heading-id, #/design, #/design/id/step
import { bySlug, chapters } from '../curriculum/curriculum.js';
import { h, icon, href, toast } from './dom.js';
import { getState, update, onChange } from './progress.js';
import { buildSidebar } from './sidebar.js';
import { renderHome, renderProgress } from './dashboard.js';
import { renderChapter } from './chapter.js';
import { buildSearch } from './search-dialog.js';

const $ = id => document.getElementById(id);
const main = $('main'), side = $('sidebar'), scrim = $('scrim'), sideBtn = $('side-toggle');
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

// ---- navbar: the same four places on every page. On a phone they are a bar at the bottom. ----
const menu = h('button', { type: 'button', 'data-page': 'chapters', 'aria-controls': 'sidebar' }, icon('chapters'), 'Chapters');
$('menu').append(menu, ...[['map', 'Map'], ['progress', 'Progress'], ['design', 'Designs']].map(([slug, name]) => h('a', { href: href(slug), 'data-page': slug }, icon(slug), name)));
const searchBtn = document.querySelector('.topbar [data-search]');
searchBtn.append(icon('search'), h('span', {}, 'Search'), h('kbd', {}, 'Ctrl K'));
$('theme').addEventListener('click', () => setTheme(getState().theme === 'light' ? 'dark' : 'light'));
function themeButton(theme) {
  const text = theme === 'light' ? 'Dark theme' : 'Light theme';
  $('theme').replaceChildren(icon(theme === 'light' ? 'moon' : 'sun'));
  $('theme').title = text;
  $('theme').setAttribute('aria-label', text);
}
const markPage = page => document.querySelectorAll('[data-page]').forEach(a => (a.dataset.page === page ? a.setAttribute('aria-current', page === 'chapters' ? 'true' : 'page') : a.removeAttribute('aria-current')));

// ---- the chapter list ----
// On a wide screen the button in the column and "Chapters" in the navbar show or hide it, and the choice is saved.
// Compact (narrow screens, the home page and the map): "Chapters" opens the list over the page.
let full = ''; // 'home' or 'map': pages that use the whole width
const compact = () => !!full || !wide.matches;
function setFull(page) {
  full = page;
  document.documentElement.toggleAttribute('data-landing', page === 'home');
  toggleMenu(false);
}
function menuButton() {
  const small = compact(), shown = getState().side === 'shown', text = shown ? 'Hide the chapter list' : 'Show the chapter list';
  menu.setAttribute('aria-expanded', small ? side.classList.contains('open') : shown);
  menu.title = small ? '' : text;
  sideBtn.setAttribute('aria-expanded', shown);
  sideBtn.title = text;
  sideBtn.replaceChildren(icon(shown ? 'side-hide' : 'side-show'));
}
function toggleMenu(open) {
  document.documentElement.toggleAttribute('data-compact', compact());
  side.classList.toggle('open', open);
  scrim.hidden = !open;
  main.inert = open;
  side.inert = !open && compact();
  menuButton();
  if (open) sidebar.reveal();
}
function applySide(value) {
  const root = document.documentElement;
  if ((root.dataset.side ?? 'shown') === value) return;
  // The text wraps differently afterwards, so keep the block being read at the same height on the screen.
  const block = [...main.querySelectorAll('.prose > *, .dash > *')].find(el => el.getBoundingClientRect().bottom > 80);
  const before = block?.getBoundingClientRect().top;
  root.dataset.side = value;
  menuButton();
  if (value === 'shown') sidebar.reveal();
  if (block && scrollY > 0) scrollBy({ top: block.getBoundingClientRect().top - before, behavior: 'instant' });
}

const openSearch = buildSearch($('search'));
const sidebar = buildSidebar(side);
searchBtn.addEventListener('click', openSearch);
const flipSide = () => update(s => { s.side = s.side === 'hidden' ? 'shown' : 'hidden'; });
sideBtn.addEventListener('click', flipSide);
menu.addEventListener('click', () => (compact() ? toggleMenu(!side.classList.contains('open')) : flipSide()));
scrim.addEventListener('click', () => toggleMenu(false));
wide.addEventListener('change', () => toggleMenu(false));
toggleMenu(false);
// On a phone the bar makes room for the text while reading on, and returns on the way up.
let lastY = 0;
addEventListener('scroll', () => {
  if (Math.abs(scrollY - lastY) < 12) return;
  document.documentElement.toggleAttribute('data-reading', scrollY > lastY && scrollY > 80 && !full);
  lastY = scrollY;
}, { passive: true });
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
  const progress = ['progress', 'dashboard'].includes(words[0]);
  const map = words[0] === 'map';
  const design = words[0] === 'design' ? words[1] ?? '' : null;
  const [slug = '', at = ''] = lab !== null ? [`lab/${lab}`, words[2]] : design !== null ? [`design/${design}`, words[2]] : words;
  // a lab belongs to the chapter that lists it, and opens when that chapter is written
  const c = lab === null ? slug && Object.hasOwn(bySlug, slug) && bySlug[slug] : chapters.find(x => x.lab === lab && x.done);
  if (slug && !c && !progress && !map && design === null) { toast(`That ${lab === null ? 'chapter' : 'lab'} does not exist.`); location.replace('#/'); return; }
  if (side.classList.contains('open')) toggleMenu(false);

  if (slug === view.slug) { view.goTo(at); return; }
  view.destroy();
  const page = slug ? (map ? 'map' : '') : 'home';
  if (full !== page) setFull(page);
  view = { slug, destroy() {}, refresh() {}, goTo() {} };
  const mine = view;
  document.title = c ? `${lab === null ? '' : 'Lab: '}${c.title} · System Design Academy` : map ? 'Map · System Design Academy' : progress ? 'Progress · System Design Academy' : 'System Design Academy';
  sidebar.setCurrent(c ? c.slug : '');
  markPage(map ? 'map' : progress ? 'progress' : design !== null ? 'design' : c ? 'chapters' : '');
  scrollTo(0, 0);
  // render functions fill `mine` and check alive() after each await, so a slow page cannot replace a newer one
  const ctx = { main, view: mine, alive: () => view === mine, at };
  const moveFocus = !first;
  first = false;
  await (design !== null ? import('./workspace.js').then(m => (design ? m.renderDesign(design, ctx) : m.renderDesigns(ctx)))
    : lab !== null ? import('./lab.js').then(m => m.renderLab(c, ctx)) : c ? renderChapter(c, ctx) : map ? import('./map.js').then(m => m.renderMap(ctx)) : progress ? renderProgress(ctx) : renderHome(ctx));
  if (moveFocus && ctx.alive() && !at) main.querySelector('h1')?.focus({ preventScroll: true });
}

onChange(s => { applyTheme(s.theme); themeButton(s.theme); applySide(s.side); sidebar.refresh(); view.refresh(); });
applyTheme(getState().theme);
themeButton(getState().theme);
addEventListener('hashchange', route);
// Clicking a link to the address already open fires no hashchange, but should still scroll there.
document.addEventListener('click', e => { if (!e.defaultPrevented && e.target.closest?.('a')?.hash === location.hash && location.hash) route(); });
route();
