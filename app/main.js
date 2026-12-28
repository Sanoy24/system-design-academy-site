// Shell: router, navbar, theme, chapter list, search dialog.
// Routes and their addresses: see routes.js.
import { bySlug, chapters } from '../curriculum/curriculum.js';
import { h, icon, href, toast } from './dom.js';
import { getState, update, onChange } from './progress.js';
import { address, go, routeOf } from './routes.js';
import { countPage } from './stats.js';
import { buildSidebar } from './sidebar.js';
import { renderHome, renderProgress } from './dashboard.js';
import { renderChapter } from './chapter.js';
import { buildSearch } from './search-dialog.js';

const $ = id => document.getElementById(id);
const main = $('main'), side = $('sidebar'), scrim = $('scrim'), sideBtn = $('side-toggle');
const phone = matchMedia('(max-width: 760px)');

// ---- theme ----
function setTheme(theme) {
  update(s => { s.theme = theme; });
}
function applyTheme(theme) {
  if (document.documentElement.dataset.theme === theme) return;
  document.documentElement.dataset.theme = theme;
  document.dispatchEvent(new CustomEvent('themechange'));
}

// ---- navbar: the same places on every page. On a phone they are a bar at the bottom, where Chapters replaces the Course button. ----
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

// ---- the course menu: a drawer over the page, on every screen ----
let full = ''; // 'home' or 'map': pages that use the whole width
function setFull(page) {
  full = page;
  document.documentElement.toggleAttribute('data-landing', page === 'home');
}
const topbar = document.querySelector('.topbar');
function toggleMenu(open) {
  side.classList.toggle('open', open);
  scrim.hidden = !open;
  main.inert = open;
  topbar.inert = open && !phone.matches; // on a phone the bar at the bottom stays in use
  side.inert = !open;
  for (const b of [sideBtn, menu]) b.setAttribute('aria-expanded', open);
  if (open) sidebar.reveal(!phone.matches);
}
function closeMenu() {
  toggleMenu(false);
  opener.focus({ preventScroll: true });
}

const openSearch = buildSearch($('search'));
const sidebar = buildSidebar(side, closeMenu);
searchBtn.addEventListener('click', openSearch);
sideBtn.prepend(icon('menu'));
let opener = sideBtn; // gets the focus back when the menu closes
for (const b of [sideBtn, menu]) b.addEventListener('click', () => {
  opener = b;
  toggleMenu(!side.classList.contains('open'));
});
scrim.addEventListener('click', closeMenu);
phone.addEventListener('change', () => toggleMenu(false));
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
  if (e.key === 'Escape' && side.classList.contains('open')) closeMenu();
});

// ---- router ----
let view = { slug: undefined, destroy() {}, refresh() {}, goTo() {} };
let first = true;

async function route() {
  const words = routeOf(location.href).split('/');
  if (location.hash.startsWith('#/')) history.replaceState(null, '', address(words.join('/'))); // an old address
  const lab = words[0] === 'lab' ? words[1] ?? '' : null;
  const progress = ['progress', 'dashboard'].includes(words[0]);
  const map = words[0] === 'map';
  const design = words[0] === 'design' ? words[1] ?? '' : null;
  const [slug = '', at = ''] = lab !== null ? [`lab/${lab}`, words[2]] : design !== null ? [`design/${design}`, words[2]] : words;
  // a lab belongs to the chapter that lists it, and opens when that chapter is written
  const c = lab === null ? slug && Object.hasOwn(bySlug, slug) && bySlug[slug] : chapters.find(x => x.lab === lab && x.done);
  if (slug && !c && !progress && !map && design === null) { toast(`That ${lab === null ? 'chapter' : 'lab'} does not exist.`); go('', true); return; }
  if (side.classList.contains('open')) toggleMenu(false);

  if (slug === view.slug) { view.goTo(at); return; }
  view.destroy();
  const page = slug ? (map ? 'map' : '') : 'home';
  if (full !== page) setFull(page);
  view = { slug, destroy() {}, refresh() {}, goTo() {} };
  const mine = view;
  // A page that was opened directly keeps the fuller title of its file.
  if (!first || main.querySelector('[data-static]')?.dataset.static !== (lab !== null ? `lab/${lab}` : words[0])) document.title = c ? `${lab === null ? '' : 'Lab: '}${c.title} · System Design Academy` : map ? 'System Design Roadmap: What to Learn, in Order · System Design Academy' : progress ? 'Progress · System Design Academy' : 'System Design Academy';
  countPage(lab !== null ? `lab/${lab}` : design ? 'design/workspace' : words[0]); // never the id of a learner's own design
  sidebar.setCurrent(c ? c.slug : '');
  markPage(map ? 'map' : progress ? 'progress' : design !== null ? 'design' : c ? 'chapters' : '');
  if (!first) scrollTo(0, 0);
  // render functions fill `mine` and check alive() after each await, so a slow page cannot replace a newer one
  const ctx = { main, view: mine, alive: () => view === mine, at, direct: first };
  const moveFocus = !first;
  first = false;
  await (design !== null ? import('./workspace.js').then(m => (design ? m.renderDesign(design, ctx) : m.renderDesigns(ctx)))
    : lab !== null ? import('./lab.js').then(m => m.renderLab(c, ctx)) : c ? renderChapter(c, ctx) : map ? import('./map.js').then(m => m.renderMap(ctx)) : progress ? renderProgress(ctx) : renderHome(ctx));
  if (moveFocus && ctx.alive() && !at) main.querySelector('h1')?.focus({ preventScroll: true });
}

onChange(s => { applyTheme(s.theme); themeButton(s.theme); sidebar.refresh(); view.refresh(); });
applyTheme(getState().theme);
themeButton(getState().theme);
addEventListener('popstate', route);
document.querySelector('.brand').href = address('');
// Links to pages of the app open without loading the site again. Everything else is left to the browser.
const isPage = r => ['', 'map', 'progress', 'design', 'lab'].includes(r.split('/')[0]) || Object.hasOwn(bySlug, r.split('/')[0]);
document.addEventListener('click', e => {
  const a = e.target.closest?.('a[href]');
  if (!a || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || a.target || a.hasAttribute('download')) return;
  const to = routeOf(a.href);
  if (to === null || !isPage(to)) return;
  e.preventDefault();
  if (a.href !== location.href) history.pushState(null, '', a.href);
  route();
});
route();
