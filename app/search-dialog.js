import { h, icon } from './dom.js';
import { go } from './routes.js';
import { search } from './search.js';
import { getState, statusOf } from './progress.js';

const label = { unwritten: 'Not written yet', locked: 'Locked', done: 'Finished', open: '' };

export function buildSearch(dialog) {
  let hits = [], active = 0;
  const input = h('input', { type: 'text', placeholder: 'Search chapters and topics', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'hits', 'aria-label': 'Search chapters and topics', autocomplete: 'off', spellcheck: 'false' });
  const list = h('ul', { id: 'hits', role: 'listbox', 'aria-label': 'Results' });
  const note = h('p', { class: 'search-note', role: 'status' });
  dialog.append(h('div', { class: 'search-field' }, icon('search'), input,
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close search', onclick: () => dialog.close() }, icon('close'))), list, note);

  function mark(i) {
    active = Math.max(0, Math.min(hits.length - 1, i));
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', n === active));
    const li = list.children[active];
    if (li) { input.setAttribute('aria-activedescendant', li.id); li.scrollIntoView({ block: 'nearest' }); }
    else input.removeAttribute('aria-activedescendant');
  }
  function choose(i) {
    if (!hits[i]) return;
    dialog.close();
    go(hits[i].chapter.slug);
  }
  function run() {
    hits = search(input.value);
    const state = getState();
    list.replaceChildren(...hits.map(({ chapter: c, topic }, i) => h('li', { id: `hit-${i}`, role: 'option', onclick: () => choose(i), onmousemove: () => active !== i && mark(i) },
      h('span', { class: 'num' }, c.number),
      h('span', { class: 'hit-text' }, h('span', { class: 'hit-title' }, c.title), topic && h('span', { class: 'hit-topic' }, topic)),
      h('span', { class: 'hit-status' }, label[statusOf(c, state)]))));
    note.textContent = !input.value.trim() ? 'Try “replication”, “retries” or “2.3”. Searches titles and topics.'
      : hits.length ? '' : `Nothing matches “${input.value.trim()}”. Try a shorter word.`;
    mark(0);
  }
  input.addEventListener('input', run);
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); mark(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); mark(active - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
  });
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  return () => {
    if (dialog.open) return;
    input.value = '';
    run();
    dialog.showModal();
    input.focus();
  };
}
