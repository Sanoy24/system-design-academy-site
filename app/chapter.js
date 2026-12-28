// Chapter page: header, Markdown body, special blocks, contents list, finish button.
import { chapters, parts, bySlug } from '../curriculum/curriculum.js';
import { h, icon, hidden, href, plural, ring, slugify } from './dom.js';
import { BASE, address } from './routes.js';
import { getState, statusOf, updateChapter, update } from './progress.js';
import { renderDiagram } from './diagram.js';
import { parseQuiz, quizBlock } from './quiz.js';
import { countEvent } from './stats.js';
import { callouts } from './callout.js';

let markedReady, hljsReady;
export const loadMarked = () => (markedReady ??= import('../vendor/marked.js').then(m => m.marked));
const loadHljs = () => (hljsReady ??= import('../vendor/highlight.js').then(m => m.default));

function header(c, state, minutes, questions) {
  return h('header', { class: 'ch-head' },
    h('p', { class: 'ch-part' }, `Chapter ${c.number} of Part ${c.part}, ${parts[c.part - 1].title}`),
    h('h1', { tabindex: '-1' }, c.title),
    c.needs.length > 0 && h('p', { class: 'ch-meta' }, h('span', {}, 'Builds on ', c.needs.flatMap((n, i) => [i ? ', ' : '', h('a', { href: href(n), class: state.chapters[n]?.done ? 'is-done' : null }, bySlug[n].title)]))),
    minutes && h('p', { class: 'ch-meta' }, h('span', {}, `${minutes} min read`), questions > 0 && h('span', {}, plural(questions, 'question')), c.lab && h('span', {}, '1 lab')));
}

// How far the reader is: a ring, the share of sections read, and the last quiz.
function progressLine(c) {
  const el = h('p', { class: 'ch-progress' });
  const fill = () => {
    const p = getState().chapters[c.slug], quiz = p?.quiz;
    el.replaceChildren(ring(p?.share ?? 0, !!p?.done), [p?.done ? 'Finished' : `${Math.round(100 * (p?.share ?? 0))}% read`, quiz && `${quiz.right} of ${quiz.total} questions correct`].filter(Boolean).join(' · '));
  };
  fill();
  return { el, fill };
}

function pager(c) {
  const i = chapters.indexOf(c);
  const side = (x, word) => x && h('a', { href: href(x.slug), class: word === 'Next' ? 'next' : 'prev' }, h('span', { class: 'aside' }, word), h('span', {}, `${x.number} ${x.title}`));
  return h('nav', { class: 'pager', 'aria-label': 'Previous and next chapter' }, side(chapters[i - 1], 'Previous'), side(chapters[i + 1], 'Next'));
}

const topicList = c => h('ul', { class: 'topics' }, c.topics.map(t => h('li', {}, t[0].toUpperCase() + t.slice(1))));

function unwritten(c, state) {
  return h('article', { class: 'page' }, header(c, state),
    h('div', { class: 'prose' }, h('p', {}, 'This chapter is not written yet. It will cover:'), topicList(c)), pager(c));
}

function locked(c, state, open) {
  const left = c.needs.filter(n => !state.chapters[n]?.done);
  return h('article', { class: 'page' }, header(c, state),
    h('div', { class: 'prose' }, h('p', {}, 'This chapter builds on work you have not finished:'),
      h('ul', { class: 'topics' }, left.map(n => h('li', {}, h('a', { href: href(n) }, `${bySlug[n].number} ${bySlug[n].title}`)))),
      h('p', {}, 'If you already know that material, go ahead.')),
    h('p', { class: 'actions' }, h('a', { class: 'btn primary', href: href(left[0]) }, `Go to ${bySlug[left[0]].number}`), h('button', { type: 'button', class: 'btn', onclick: open }, 'Open anyway')), pager(c));
}

// ---- special blocks ----

function codeBlock(pre, lang) {
  const code = pre.firstElementChild;
  const copy = h('button', { type: 'button', class: 'copy', onclick: async () => {
    try { await navigator.clipboard.writeText(code.textContent); copy.textContent = 'Copied'; } catch { copy.textContent = 'Copy failed'; }
    setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
  } }, 'Copy');
  const box = h('figure', { class: 'code' }, h('figcaption', {}, h('span', {}, lang || 'text'), copy));
  pre.replaceWith(box);
  box.append(pre);
  pre.tabIndex = 0;
  if (lang) loadHljs().then(hl => { if (hl.getLanguage(lang)) hl.highlightElement(code); });
}

function checklist(pre, c) {
  const items = pre.textContent.split('\n').map(s => s.replace(/^[-*]\s+/, '').trim()).filter(Boolean);
  const saved = new Set(getState().chapters[c.slug]?.checks);
  pre.replaceWith(h('ul', { class: 'checklist' }, items.map(text => {
    const box = h('input', { type: 'checkbox', onchange: () => updateChapter(c.slug, p => { p.checks = p.checks.filter(x => x !== text); if (box.checked) p.checks.push(text); }) });
    box.checked = saved.has(text);
    return h('li', {}, h('label', {}, box, h('span', {}, text)));
  })));
}

async function loadViz(el) {
  const id = el.localName.slice(4);
  try { await import(`../viz/${id}.js`); }
  catch (e) { console.error(e); el.replaceWith(h('p', { class: 'notice' }, 'This simulation could not be loaded. Reload the page to try again.')); }
}

// Code, diagrams, checklists, tables and links, in the chapter body or in text the quiz adds later.
export function dress(root, c) {
  for (const code of root.querySelectorAll('pre > code')) {
    const lang = [...code.classList].find(x => x.startsWith('language-'))?.slice(9) ?? '';
    if (lang === 'mermaid') renderDiagram(code.parentElement);
    else if (lang === 'checklist') checklist(code.parentElement, c);
    else if (lang !== 'quiz') codeBlock(code.parentElement, lang);
  }
  for (const t of root.querySelectorAll('table')) { const box = h('div', { class: 'table', tabindex: '0', role: 'region', 'aria-label': 'Table' }); t.replaceWith(box); box.append(t); }
  for (const a of root.querySelectorAll('a[href^="http"]')) { a.target = '_blank'; a.rel = 'noopener'; }
  for (const a of root.querySelectorAll('a[href^="#/"]')) a.href = address(a.getAttribute('href').slice(2));
}

function quiz(pre, c, marked) {
  const rich = (text, inline) => {
    const el = h(inline ? 'span' : 'div', { class: inline ? null : 'rich' });
    el.innerHTML = inline ? marked.parseInline(text) : marked.parse(text);
    dress(el, c);
    return el;
  };
  try { pre.replaceWith(quizBlock(parseQuiz(pre.textContent), c.slug, rich)); }
  catch (e) { console.error(e); pre.replaceWith(h('p', { class: 'notice' }, 'This quiz could not be loaded.')); }
}

// Gives every heading an id, for the contents list and links.
export function anchor(body) {
  const used = new Set();
  for (const el of body.querySelectorAll('h2, h3')) {
    let id = slugify(el.textContent) || 'section';
    for (let n = 2; used.has(id); n++) id = `${slugify(el.textContent)}-${n}`;
    used.add(id);
    el.id = id;
    el.tabIndex = -1;
  }
}

function enhance(body, c, marked) {
  anchor(body);
  dress(body, c);
  for (const code of body.querySelectorAll('pre > code.language-quiz')) quiz(code.parentElement, c, marked);
  const viz = new Map([...body.querySelectorAll('*')].filter(e => e.localName.startsWith('viz-')).map(e => [e.localName, e]));
  viz.forEach(loadViz);
  for (const el of [...body.querySelectorAll('*')].filter(e => e.localName.startsWith('lab-'))) import('./lab.js').then(m => m.labCard(el));
  for (const el of [...body.querySelectorAll('*')].filter(e => e.localName.startsWith('design-'))) import('./workspace.js').then(m => m.briefCard(el));
}

function finishBar(c) {
  const box = h('div', { class: 'finish' });
  const fill = () => {
    const done = getState().chapters[c.slug]?.done;
    if (box.dataset.done === String(!!done)) return;
    box.dataset.done = String(!!done);
    const next = chapters[chapters.indexOf(c) + 1];
    box.replaceChildren(done ? h('p', {}, icon('check'), 'You finished this chapter.') : h('p', {}, 'Finished reading and practising?'),
      h('p', { class: 'actions' },
        !!done && next?.done && h('a', { class: 'btn primary', href: href(next.slug) }, `Go to ${next.number}`),
        h('button', { type: 'button', class: done ? 'btn quiet' : 'btn primary', onclick: () => { updateChapter(c.slug, p => { p.done = done ? 0 : Date.now(); }); if (!done) countEvent('chapter-finished', c.slug); box.querySelector('.btn')?.focus(); } }, done ? 'Mark as unfinished' : 'Mark as finished')));
  };
  fill();
  return { box, fill };
}

// ---- page ----

// Contents list, inline and at the side, that follows the reading position.
// `onHere` gets the id of the current section. `onRead` gets the ids of the sections read so far, and their share of all.
// A section counts as read when its end has been on the screen. `read` holds the ids from earlier visits.
export function contents(body, slug, view, { onHere = () => {}, onRead = () => {}, read = [] } = {}) {
  const heads = [...body.querySelectorAll('h2')];
  const seen = new Set(heads.map(x => x.id).filter(id => read.includes(id)));
  const links = heads.map(x => h('a', { href: href(slug, x.id), 'data-read': seen.has(x.id) }, x.textContent, h('span', { class: 'tick' }, icon('check'), hidden(' (read)'))));
  const subs = heads.map(() => []); // the subsections of each section, as [heading, link]
  let part = -1;
  for (const x of body.querySelectorAll('h2, :scope > h3')) {
    if (x.localName === 'h2') part++;
    else subs[part]?.push([x, h('a', { href: href(slug, x.id) }, x.textContent)]);
  }
  const side = () => h('ol', { class: 'toc-list' }, links.map((a, n) => h('li', {}, a, subs[n].length > 0 && h('ol', {}, subs[n].map(([, s]) => h('li', {}, s))))));
  const inline = () => h('ol', {}, heads.map(x => h('li', {}, h('a', { href: href(slug, x.id) }, x.textContent))));
  const many = heads.length > 2;

  let here = null, hereSub = null, frame = 0;
  const spy = () => {
    frame = 0;
    let i = -1;
    heads.forEach((x, n) => { if (x.getBoundingClientRect().top < 140) i = n; });
    if (scrollY + innerHeight >= document.documentElement.scrollHeight - 4 && scrollY > 0) i = heads.length - 1;
    let more = false;
    heads.forEach((x, n) => {
      if (seen.has(x.id)) return;
      const end = (heads[n + 1] ?? body).getBoundingClientRect()[heads[n + 1] ? 'top' : 'bottom'];
      if (end < 160 || end > innerHeight) return; // just above a heading that was jumped to, or not reached yet
      seen.add(x.id);
      links[n].setAttribute('data-read', '');
      more = true;
    });
    if (more) onRead([...seen], seen.size / heads.length);
    const sub = subs[i]?.findLast(([x]) => x.getBoundingClientRect().top < 140)?.[1] ?? null;
    if (i === here && sub === hereSub) return;
    hereSub?.removeAttribute('data-sub');
    sub?.setAttribute('data-sub', '');
    links[here]?.removeAttribute('aria-current');
    hereSub?.removeAttribute('aria-current');
    (sub ?? links[i])?.setAttribute('aria-current', 'location');
    const moved = i !== here && !(here === null && i < 0); // opening a chapter at its top keeps the place saved before
    here = i;
    hereSub = sub;
    links.forEach((a, n) => a.toggleAttribute('data-here', n === i));
    // Keep the current entry in sight in a long list, without moving the page.
    const a = sub ?? links[Math.max(i, 0)], box = a?.closest('.toc-list'), r = a?.getBoundingClientRect(), b = box?.getBoundingClientRect();
    if (i < 0) box?.scrollTo(0, 0);
    else if (box && (r.top < b.top + 30 || r.bottom > b.bottom - 30)) box.scrollTop += r.top - b.top - b.height / 3;
    if (moved) onHere(heads[i]?.id);
  };
  const onScroll = () => { frame ||= requestAnimationFrame(spy); };
  return {
    inline: many && h('details', { class: 'toc-inline' }, h('summary', {}, icon('chevron'), 'On this page'), inline()),
    side: many && h('nav', { class: 'toc', 'aria-label': 'On this page' }, h('p', {}, 'On this page'), side()),
    // Call once the page is in the document. Goes to the heading `at` first, if there is one.
    async start({ at, alive }) {
      view.goTo = id => {
        const el = id && document.getElementById(id);
        if (!el) { if (!id) scrollTo(0, 0); return; }
        el.scrollIntoView();
        el.focus({ preventScroll: true });
      };
      if (at) { await document.fonts.ready; if (!alive()) return; view.goTo(at); }
      addEventListener('scroll', onScroll, { passive: true });
      view.destroy = () => { removeEventListener('scroll', onScroll); cancelAnimationFrame(frame); };
      spy();
    },
  };
}

export async function renderChapter(c, ctx) {
  const { main, view, alive } = ctx;
  const state = getState();
  const status = statusOf(c, state);
  if (status === 'unwritten') { main.replaceChildren(unwritten(c, state)); return; }
  const opened = state.chapters[c.slug];
  // Somebody who comes straight here, from a search engine or a link, came for this chapter: show it.
  if (status === 'locked' && !opened && !ctx.direct) { main.replaceChildren(locked(c, state, () => { updateChapter(c.slug, () => {}); renderChapter(c, ctx).then(() => main.querySelector('h1').focus({ preventScroll: true })); scrollTo(0, 0); })); return; }

  // The page file already holds the text (tools/pages.mjs): leave it there until the full chapter is ready.
  if (!main.querySelector(`[data-static="${c.slug}"]`)) main.replaceChildren(h('article', { class: 'page' }, header(c, state), h('p', { class: 'aside', role: 'status' }, 'Loading chapter')));
  let text, marked;
  try {
    [marked, text] = await Promise.all([loadMarked(), fetch(`${BASE}chapters/${c.slug}.md`, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); })]);
  } catch (e) {
    console.error(e);
    if (alive()) main.replaceChildren(h('article', { class: 'page' }, header(c, state), h('p', { class: 'notice' }, 'This chapter could not be loaded. Check your connection, then try again.'),
      h('p', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: () => renderChapter(c, ctx) }, 'Try again'))));
    return;
  }
  if (!alive()) return;

  const body = h('div', { class: 'prose' });
  body.innerHTML = callouts(marked.parse(text)); // chapters are our own files, not user input
  const minutes = Math.max(1, Math.round(body.textContent.trim().split(/\s+/).length / 220));
  enhance(body, c, marked);
  const place = opened?.at, resume = place && !ctx.at && body.querySelector(`h2[id="${CSS.escape(place)}"]`);
  const toc = contents(body, c.slug, view, { read: opened?.read,
    onRead: (read, share) => updateChapter(c.slug, p => { p.read = read; p.share = share; }),
    onHere: at => {
      if (getState().chapters[c.slug]?.at !== at) updateChapter(c.slug, p => { if (at) p.at = at; else delete p.at; });
    } });
  const finish = finishBar(c), progress = progressLine(c);
  const head = header(c, state, minutes, body.querySelectorAll('.quiz .q').length);
  head.append(progress.el);
  main.replaceChildren(h('div', { class: 'with-toc' }, toc.side,
    h('article', { class: 'page' }, head,
      resume && h('a', { class: 'pick-up', href: href(c.slug, place) }, icon('chevron'), h('span', {}, 'Pick up at ', h('em', {}, resume.textContent))),
      toc.inline, body, finish.box, pager(c))));
  update(s => { s.current = c.slug; (s.chapters[c.slug] ??= { done: 0, checks: [] }); });
  view.refresh = () => { finish.fill(); progress.fill(); };
  await toc.start(ctx);
}
