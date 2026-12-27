// Design workspace: the list of designs, one design with its steps, and the card inside a chapter.
import { bySlug } from '../curriculum/curriculum.js';
import { briefs, briefById, answers } from '../curriculum/briefs.js';
import { h, icon, hidden, href, plural, toast } from './dom.js';
import { go } from './routes.js';
import { getState, update, persistent } from './progress.js';
import { steps, decisionFields, newDesign, newId, filled, review, toMarkdown } from './design.js';
import { buildBoard } from './board.js';

const titleOf = d => d.title.trim() || 'Untitled design';
const open = (id, step) => go(`design/${id}${step ? '/' + step : ''}`);
const read = slug => bySlug[slug]?.done && h('a', { href: href(slug) }, bySlug[slug].title);
const storageNotice = () => !persistent && h('p', { class: 'notice' }, 'This browser is blocking storage or has no room left, so your work will be lost when you close the page. Download it from the Review step before you leave.');

function create(title, brief = null) {
  const id = newId();
  update(s => { s.designs[id] = newDesign(title, brief); });
  open(id, 'requirements');
}
const latestFor = brief => Object.entries(getState().designs).filter(([, d]) => d.brief === brief).sort((a, b) => b[1].at - a[1].at)[0]?.[0];

// Replaces <design-ID></design-ID> in a chapter.
export function briefCard(el) {
  const b = briefById[el.localName.slice(7)];
  if (!b) { console.error(`No brief for ${el.localName}`); el.remove(); return; }
  const mine = latestFor(b.id);
  el.replaceWith(h('aside', { class: 'lab-card' },
    h('p', { class: 'lab-title' }, `Design it yourself first: ${b.title}`),
    h('p', {}, b.ask),
    h('p', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: () => { const id = latestFor(b.id); if (id) open(id); else create(b.title, b.id); } }, mine ? 'Continue your design' : 'Open the workspace'))));
}

export function renderDesigns(ctx) {
  const { main, view } = ctx;
  document.title = 'System Design Practice Problems · System Design Academy';
  const mine = h('div');
  const fill = () => {
    const list = Object.entries(getState().designs).sort((a, b) => b[1].at - a[1].at);
    const day = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
    mine.replaceChildren(storageNotice() || '', ...(list.length ? [h('section', { 'aria-labelledby': 'mine-title' }, h('h2', { id: 'mine-title' }, 'Your designs'),
      h('ul', { class: 'plain ws-list' }, list.map(([id, d]) => h('li', {},
        h('div', {}, h('a', { href: href(`design/${id}`) }, titleOf(d)), h('p', { class: 'aside' }, `Changed ${day.format(d.at)}. ${plural(d.nodes.length, 'component')}, ${plural(d.decisions.length, 'decision')}.`)),
        h('button', { type: 'button', class: 'btn quiet', 'aria-label': `Delete ${titleOf(d)}`, onclick: () => {
          if (!confirm(`Delete "${titleOf(d)}"? This cannot be undone.`)) return;
          update(s => { delete s.designs[id]; });
          toast('Design deleted.');
          main.querySelector('h1').focus();
        } }, 'Delete')))))] : []));
  };
  fill();
  view.refresh = fill;
  main.replaceChildren(h('div', { class: 'dash' },
    h('header', { class: 'lead' }, h('h1', { tabindex: '-1' }, 'Design workspace'),
      h('p', {}, 'Take one problem from its requirements to a diagram, and write down why you chose what you chose. Then stop a component and see what goes down with it.'),
      h('p', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: () => create('') }, 'Start with a blank design'))),
    mine,
    h('section', { 'aria-labelledby': 'briefs-title' }, h('h2', { id: 'briefs-title' }, 'Problems to practise on'),
      h('ul', { class: 'plain ws-briefs' }, briefs.map(b => h('li', {}, h('h3', {}, b.title), h('p', {}, b.ask),
        h('button', { type: 'button', class: 'btn', 'aria-label': `Design this: ${b.title}`, onclick: () => create(b.title, b.id) }, 'Design this'))))),
    h('p', { class: 'aside ws-foot' }, 'Designs are saved in this browser only. They are part of "Export progress" on the Progress page.')));
}

export function renderDesign(id, ctx) {
  const { main, view } = ctx;
  let d = Object.hasOwn(getState().designs, id) ? getState().designs[id] : null;
  if (!d) { toast('That design does not exist in this browser.'); go('design', true); return; }
  const brief = d.brief && briefById[d.brief];

  // ---- saving: shortly after the last change, and at once when leaving ----
  let timer = null, step = null, briefBox = null;
  const status = h('span', { class: 'aside', role: 'status' }), warn = h('div');
  function save() {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    d.at = Date.now();
    update(s => { s.designs[id] = structuredClone(d); });
    status.textContent = persistent ? 'Saved in this browser' : 'Not saved';
    warn.replaceChildren(storageNotice() || '');
  }
  function changed() {
    status.textContent = 'Saving';
    clearTimeout(timer);
    timer = setTimeout(save, 400);
    marks();
  }
  const leaving = () => { if (document.visibilityState === 'hidden') save(); };
  document.addEventListener('visibilitychange', leaving);
  addEventListener('pagehide', save);
  view.destroy = () => { save(); document.removeEventListener('visibilitychange', leaving); removeEventListener('pagehide', save); };
  // another tab may change, delete or replace this design
  view.refresh = () => {
    const now = getState().designs[id];
    if (timer) return;
    if (!now) { toast('This design was deleted.'); go('design', true); return; }
    if (now.at !== d.at) { d = now; title.value = d.title; rename(); show(step); }
  };

  // ---- frame ----
  const title = h('input', { type: 'text', class: 'ws-h1', maxlength: '120', placeholder: 'Untitled design', 'aria-label': 'Title of the design', autocomplete: 'off', oninput: () => { d.title = title.value; rename(); changed(); } });
  title.value = d.title;
  const rename = () => { heading.textContent = titleOf(d); document.title = `${titleOf(d)} · System Design Academy`; };
  const heading = h('h1', { tabindex: '-1', class: 'vh' }, titleOf(d));
  const tabs = steps.map(s => h('a', { href: href(`design/${id}/${s.id}`) }, h('span', { class: 'mark' }), s.name));
  const marks = () => steps.forEach((s, i) => { const ok = filled(d, s); tabs[i].firstChild.replaceChildren(...(ok ? [icon('check'), hidden('filled in: ')] : [])); });
  const body = h('div', { class: 'ws-body' });
  main.replaceChildren(h('div', { class: 'ws' },
    h('header', {}, h('p', { class: 'ch-part' }, h('a', { href: href('design') }, 'All designs')), heading, h('div', { class: 'ws-top' }, title, status), warn,
      briefBox = brief && h('details', { class: 'ws-brief', open: true }, h('summary', {}, icon('chevron'), 'The problem'), h('div', {},
        h('p', { class: 'ws-ask' }, brief.ask),
        h('div', { class: 'ws-cols' }, h('div', {}, h('h2', {}, 'What you are told'), h('ul', {}, brief.facts.map(f => h('li', {}, f)))),
          h('div', {}, h('h2', {}, 'Questions worth your time'), h('ul', {}, brief.think.map(f => h('li', {}, f))))),
        read(brief.chapter) && h('p', { class: 'aside' }, 'Worked through in ', read(brief.chapter), '. Try your own design first.')))),
    h('nav', { class: 'ws-steps', 'aria-label': 'Steps of the design' }, tabs), body));
  warn.replaceChildren(storageNotice() || '');
  rename();

  // ---- steps ----
  let boxes = 0;
  function box(label, hint, value, set, rows = 5) {
    const no = `ws-t${++boxes}`;
    const el = h('textarea', { id: no, rows, maxlength: '20000', 'aria-describedby': `${no}h`, oninput: () => { set(el.value); changed(); } });
    el.value = value ?? '';
    return h('div', { class: 'ws-box' }, h('label', { for: no }, label), h('p', { class: 'aside', id: `${no}h` }, hint), el);
  }

  function decisions() {
    const listEl = h('div');
    const fill = focus => {
      listEl.replaceChildren(...d.decisions.map((x, i) => {
        const no = `ws-d${++boxes}`;
        const what = h('input', { type: 'text', id: no, maxlength: '300', placeholder: 'For example: keep orders in PostgreSQL', autocomplete: 'off', oninput: () => { x.what = what.value; changed(); } });
        what.value = x.what;
        return h('section', { class: 'ws-decision', 'aria-label': `Decision ${i + 1}` },
          h('div', { class: 'ws-box' }, h('label', { for: no }, `Decision ${i + 1}`), what),
          h('div', { class: 'ws-cols' }, decisionFields.map(([k, name, hint]) => box(name, hint, x[k], v => { x[k] = v; }, 3))),
          h('button', { type: 'button', class: 'btn quiet', onclick: () => {
            if (Object.values(x).some((v, j) => j && v.trim()) && !confirm(`Remove decision ${i + 1}?`)) return;
            d.decisions = d.decisions.filter(y => y !== x); changed(); fill(); add.focus();
          } }, 'Remove this decision'));
      }));
      if (focus) listEl.lastChild.querySelector('input').focus();
    };
    const add = h('button', { type: 'button', class: 'btn', onclick: () => { d.decisions.push({ id: newId(), what: '', ...Object.fromEntries(decisionFields.map(([k]) => [k, ''])) }); changed(); fill(true); } }, 'Add a decision');
    fill();
    return [h('p', { class: 'ws-intro' }, 'Record the choices that would be hard to undo: where the data lives, what is done later, what is allowed to be old. A choice without a cost has usually not been thought through.'), listEl, h('p', { class: 'actions' }, add)];
  }

  /** Our decisions for this problem, closed until the learner asks. Only when the chapter that explains them is written. */
  function ourAnswer() {
    const full = brief && answers[brief.id] && read(brief.chapter);
    return full && h('details', { class: 'ws-brief ws-answer' }, h('summary', {}, icon('chevron'), 'Compare with our answer'), h('div', {},
      h('p', { class: 'ws-ask' }, 'Finish your own design first. Then look for the decisions where we differ. Yours can be just as good, if you can give the reason and the price.'),
      h('ol', { class: 'plain ws-findings' }, answers[brief.id].map(([what, why]) => h('li', {}, h('h4', {}, what), h('p', {}, why)))),
      h('p', { class: 'aside' }, 'Every step, with the numbers and the failures: ', full)));
  }

  function findings() {
    const all = review(d), drawn = all.filter(f => f.ids.length || f.step === 'diagram'), rest = all.filter(f => !drawn.includes(f));
    const part = (name, items) => items.length > 0 && h('section', {}, h('h3', {}, name), h('ul', { class: 'plain ws-findings' }, items.map(f => h('li', {}, h('h4', {}, f.title), h('p', {}, f.text),
      h('p', { class: 'ws-links' }, h('a', { href: href(`design/${id}/${f.ids.length ? 'diagram' : f.step}`), onclick: () => { focusOn = f.ids[0] ?? null; } }, f.ids.length ? 'Show it in the diagram' : 'Go to that step'),
        read(f.read) && h('span', {}, 'Read: ', read(f.read)))))));
    const download = () => {
      const url = URL.createObjectURL(new Blob([toMarkdown(d, brief)], { type: 'text/markdown' }));
      h('a', { href: url, download: `${titleOf(d).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'design'}.md` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    return [h('p', { class: 'ws-intro' }, all.length ? `${plural(all.length, 'question')} to answer. ` : 'No open questions found. ',
      'They come from fixed rules that look at your boxes, arrows and empty fields. The rules cannot tell whether an idea is good, so a short list does not prove that a design is right.'),
    part('In the diagram', drawn), part('In your notes', rest), ourAnswer(),
    h('section', {}, h('h3', {}, 'Take it with you'), h('p', { class: 'aside' }, 'One Markdown file with everything you wrote, and the diagram as Mermaid text, which GitHub draws.'), h('p', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: download }, 'Download the design')))].filter(Boolean);
  }

  let focusOn = null;
  function show(name) {
    const i = Math.max(0, steps.findIndex(s => s.id === name)), s = steps[i];
    step = s.id;
    tabs.forEach((t, j) => (j === i ? t.setAttribute('aria-current', 'step') : t.removeAttribute('aria-current')));
    const board = s.id === 'diagram' && buildBoard(d, changed, focusOn);
    focusOn = null;
    const next = steps[i + 1];
    body.replaceChildren(h('h2', { tabindex: '-1', class: board ? 'vh' : 'ws-h2' }, s.name),
      ...(board ? [board.root] : s.id === 'decisions' ? decisions() : s.id === 'review' ? findings() : s.fields.map(([k, label, hint]) => box(label, hint, d.notes[k], v => { d.notes[k] = v; }))),
      next ? h('p', { class: 'actions ws-next' }, h('a', { class: 'btn', href: href(`design/${id}/${next.id}`) }, `Next: ${next.name}`)) : '');
    if (board) { board.shown(); if (briefBox) briefBox.open = false; } // the diagram needs the height
    marks();
    tabs[i].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  view.goTo = name => {
    show(name);
    const h2 = body.querySelector('h2');
    h2.focus({ preventScroll: true });
    if (main.querySelector('.ws-steps').getBoundingClientRect().top < 0) main.querySelector('.ws-steps').scrollIntoView();
  };
  show(ctx.at || steps.find(s => s.id !== 'review' && !filled(d, s))?.id || 'review');
}
