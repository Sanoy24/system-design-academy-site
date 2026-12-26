import { chapters, parts, bySlug } from '../curriculum/curriculum.js';
import { h, href, plural, toast } from './dom.js';
import { getState, insights, statusOf, exportText, importText, reset, persistent } from './progress.js';
import { buildMap } from './map.js';
import { buildBanner, buildTour, promise } from './home.js';

const SHOWCASE = 'design-ride-sharing'; // a first visit shows how much a real design builds on
const percent = (a, b) => Math.round((a / b) * 100);
const link = (c, at) => h('a', { href: href(c.slug, at) }, c.title);

const hasStarted = (state, info) => {
  const cur = bySlug[state.current];
  return info.finished.length > 0 || (!!cur && statusOf(cur, state) !== 'unwritten');
};

function lead(state, info) {
  const cur = bySlug[state.current];
  const status = cur && statusOf(cur, state);
  const resume = cur && status !== 'done' && status !== 'unwritten' ? cur : info.next;
  const at = resume && state.chapters[resume.slug]?.at;
  const where = resume && `chapter ${resume.number}, part ${resume.part}: ${parts[resume.part - 1].title}.`;
  return h('header', { class: 'lead' },
    h('h1', { tabindex: '-1' }, resume ? resume.title : 'You have finished every chapter written so far'),
    resume && h('p', {}, resume === cur ? `You are in ${where}` : `Next is ${where}`),
    resume && h('p', { class: 'actions' }, h('a', { class: 'btn primary', href: href(resume.slug, at) }, resume === cur ? 'Continue reading' : 'Start this chapter')));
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
  return h('section', { class: 'report', 'aria-labelledby': 'report-title' }, h('h2', { id: 'report-title' }, 'Your progress'), h('dl', {}, rows),
    !quizzes.length && h('p', { class: 'aside' }, 'After your first chapter quiz, this also shows your scores, weak topics and what to revise.'));
}

function designs(state) {
  const n = Object.keys(state.designs).length;
  return h('section', { 'aria-labelledby': 'designs-title' }, h('h2', { id: 'designs-title' }, 'Design workspace'),
    h('p', { class: 'aside' }, n ? `You have ${plural(n, 'design')} in this browser.` : 'Take a real problem from its requirements to a diagram, then see which questions your design leaves open.'),
    h('p', { class: 'actions' }, h('a', { class: 'btn', href: '#/design' }, n ? 'Open your designs' : 'Start a design')));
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

export function renderDashboard(ctx) {
  const { main, view } = ctx;
  const state = getState();
  const info = insights(state, chapters);
  const started = hasStarted(state, info);
  ctx.setLanding(!started);
  const map = buildMap(info.finished.length ? (info.next ?? info.finished.at(-1)).slug : SHOWCASE, started ? null : promise);
  const warn = h('div'), top = h('div'), mid = h('div');
  const opening = started ? buildBanner(top) : buildTour({ written: info.written.length });
  const fill = () => {
    const s = getState(), i = insights(s, chapters);
    if (hasStarted(s, i) !== started) { view.destroy(); renderDashboard(ctx); scrollTo(0, 0); return; } // imported or erased
    warn.replaceChildren(...(persistent ? [] : [h('p', { class: 'notice' }, 'This browser is blocking storage, so progress will be lost when you close the page. Export it before you leave.')]));
    if (started) { top.replaceChildren(lead(s, i)); mid.replaceChildren(report(i), designs(s)); }
    map.refresh();
  };
  fill();
  main.replaceChildren(...(started
    ? [h('div', { class: 'dash' }, warn, opening.root, map.root, mid, dataTools())]
    : [opening.root, h('div', { class: 'dash' }, warn, map.root, dataTools())]));
  view.refresh = fill;
  view.destroy = () => { map.destroy(); opening.destroy(); };
}
