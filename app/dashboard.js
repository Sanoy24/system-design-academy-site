import { chapters, parts, bySlug } from '../curriculum/curriculum.js';
import { h, href, plural, toast } from './dom.js';
import { getState, insights, statusOf, exportText, importText, reset, persistent } from './progress.js';
import { buildTour } from './home.js';
import { outline } from './outline.js';
import { optedOut, setOptOut } from './stats.js';

const percent = (a, b) => Math.round((a / b) * 100);
const link = (c, at) => h('a', { href: href(c.slug, at) }, c.title);

/** The chapter to go on with: the open one, else the next that is ready. */
function resumeOf(state, info) {
  const cur = bySlug[state.current];
  const status = cur && statusOf(cur, state);
  const reading = !!cur && status !== 'done' && status !== 'unwritten';
  const chapter = reading ? cur : info.next;
  return { chapter, reading, started: reading || info.finished.length > 0, link: chapter && href(chapter.slug, state.chapters[chapter.slug]?.at) };
}

function lead(state, info) {
  const { chapter: c, reading, link: to } = resumeOf(state, info);
  return h('header', { class: 'lead' },
    h('h1', { tabindex: '-1' }, 'Your progress'),
    c ? h('div', { class: 'resume' },
      h('div', {}, h('p', { class: 'aside' }, reading ? 'You are reading' : info.finished.length ? 'Next for you' : 'Start here'),
        h('p', { class: 'resume-title' }, h('span', { class: 'num' }, c.number), ' ', c.title),
        h('p', { class: 'aside' }, `Part ${c.part}: ${parts[c.part - 1].title}`)),
      h('a', { class: 'btn primary', href: to }, reading ? 'Continue reading' : 'Start this chapter'))
      : h('p', {}, 'You have finished every chapter written so far.'));
}

const meter = (value, max, label) => h('span', { class: 'meter', role: 'img', 'aria-label': label }, h('span', { style: `width:${percent(value, max)}%` }));

function report(info) {
  const { finished, written, quizzes, weak, mastered, revise } = info;
  const rows = [h('div', { class: 'row' }, h('dt', {}, 'Chapters finished'), h('dd', {}, h('p', {}, h('strong', {}, `${finished.length} of ${chapters.length}`), written.length < chapters.length ? ` (${written.length} written so far)` : ''),
    meter(finished.length, chapters.length, `${percent(finished.length, chapters.length)}% of the course finished`)))];
  if (quizzes.length) {
    const recent = [...quizzes].sort((a, b) => b.at - a.at).slice(0, 5);
    rows.push(h('div', { class: 'row' }, h('dt', {}, 'Quiz answers'), h('dd', {},
      h('p', {}, h('strong', {}, `${percent(info.right, info.total)}% right`), ` across ${plural(quizzes.length, 'chapter')}, latest attempts`),
      h('ul', { class: 'plain scores' }, recent.map(q => h('li', {}, link(q.chapter), h('span', { class: 'figure' }, `${q.right}/${q.total}`)))))));
  }
  const topicList = list => h('ul', { class: 'plain scores' }, list.slice(0, 8).map(t => h('li', {}, h('span', {}, t.topic, ' ', h('span', { class: 'aside' }, 'in ', t.chapters.flatMap((c, i) => [i ? ', ' : '', link(c)]))), h('span', { class: 'figure' }, `${t.right}/${t.total}`))));
  if (weak.length) rows.push(h('div', { class: 'row weak' }, h('dt', {}, 'Weak topics'), h('dd', {}, topicList(weak))));
  if (mastered.length) rows.push(h('div', { class: 'row' }, h('dt', {}, 'Mastered topics'), h('dd', {}, topicList(mastered))));
  if (revise.length) rows.push(h('div', { class: 'row' }, h('dt', {}, 'Worth revising'), h('dd', {}, h('ul', { class: 'plain' }, revise.slice(0, 6).map(r =>
    h('li', {}, link(r.chapter), ' ', h('span', { class: 'aside' }, r.reason === 'weak' ? `you missed questions on ${r.topics.join(', ')}` : `last seen ${plural(r.days, 'day')} ago`)))))));
  return h('section', { class: 'report', 'aria-labelledby': 'report-title' }, h('h2', { id: 'report-title' }, 'Chapters and quizzes'), h('dl', {}, rows),
    !quizzes.length && h('p', { class: 'aside' }, 'After your first chapter quiz, this also shows your scores, weak topics and what to revise.'));
}

function designs(state) {
  const n = Object.keys(state.designs).length;
  return h('section', { 'aria-labelledby': 'designs-title' }, h('h2', { id: 'designs-title' }, 'Design workspace'),
    h('p', { class: 'aside' }, n ? `You have ${plural(n, 'design')} in this browser.` : 'Take a real problem from its requirements to a diagram, then see which questions your design leaves open.'),
    h('p', { class: 'actions' }, h('a', { class: 'btn', href: href('design') }, n ? 'Open your designs' : 'Start a design')));
}

function dataTools() {
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => {
    const f = file.files[0];
    file.value = '';
    if (!f || !confirm('Replace the progress and designs in this browser with the file?')) return;
    try { importText(await f.text()); toast('Progress imported.'); } catch (e) { toast(e.message); }
  } });
  const save = () => {
    const url = URL.createObjectURL(new Blob([exportText()], { type: 'application/json' }));
    h('a', { href: url, download: `system-design-academy-${new Date().toISOString().slice(0, 10)}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return h('section', { class: 'data', 'aria-labelledby': 'data-title' }, h('h2', { id: 'data-title' }, 'Your data'),
    h('p', {}, 'Progress and designs are saved in this browser only. Export them to keep a copy or move to another device.'),
    h('p', { class: 'actions' },
      h('button', { type: 'button', class: 'btn', onclick: save }, 'Export progress'),
      h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, 'Import progress'), file,
      h('button', { type: 'button', class: 'btn quiet', onclick: () => { if (confirm('Erase all progress and designs in this browser? This cannot be undone.')) { reset(); toast('Progress erased.'); } } }, 'Erase progress')));
}

function visits() {
  const box = h('input', { type: 'checkbox', onchange: () => {
    const saved = setOptOut(!box.checked);
    toast(!saved ? 'This browser blocks storage, so the choice lasts until you close the page.' : box.checked ? 'Your visits are counted again.' : 'Your visits are no longer counted.');
  } });
  box.checked = !optedOut();
  return h('section', { 'aria-labelledby': 'visits-title' }, h('h2', { id: 'visits-title' }, 'Visitor counts'),
    h('p', {}, 'We count which pages are opened, and how often chapters and quizzes are finished and labs downloaded, to see what is useful. ', h('a', { href: 'https://www.goatcounter.com/' }, 'GoatCounter'), ' does the counting, without cookies. Your answers, scores and designs are never sent.'),
    h('p', {}, h('label', { class: 'choice' }, box, h('span', {}, 'Count my visits'))));
}

const blocked = () => (persistent ? [] : [h('p', { class: 'notice' }, 'This browser is blocking storage, so progress will be lost when you close the page. Export it from the Progress page before you leave.')]);

/** The home page: the same for everyone, except that its first button leads back to where you were. */
export function renderHome({ main, view }) {
  const read = () => { const s = getState(), i = insights(s, chapters); return { i, r: resumeOf(s, i) }; };
  const { i, r } = read();
  const tour = buildTour({ written: i.written.length, resume: r });
  const warn = h('div', { class: 'dash' }), list = h('div', { class: 'dash' });
  list.innerHTML = outline();
  view.refresh = () => { warn.replaceChildren(...blocked()); tour.setResume(read().r); };
  view.destroy = tour.destroy;
  main.replaceChildren(tour.root, warn, list);
  view.refresh();
}

export function renderProgress({ main, view }) {
  const warn = h('div'), top = h('div'), mid = h('div');
  view.refresh = () => {
    const s = getState(), i = insights(s, chapters);
    warn.replaceChildren(...blocked());
    top.replaceChildren(lead(s, i));
    mid.replaceChildren(report(i), designs(s));
  };
  view.refresh();
  main.replaceChildren(h('div', { class: 'dash' }, warn, top, mid, dataTools(), visits()));
}
