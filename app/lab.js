// Labs: the card inside a chapter, and the page with the instructions and the files.
import { h, href } from './dom.js';
import { loadMarked, dress, anchor, contents } from './chapter.js';
import { zip } from './zip.js';
import { BASE } from './routes.js';
import { countEvent } from './stats.js';

const load = async (id, file) => {
  const r = await fetch(`${BASE}labs/${id}/${file}`, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`);
  return r;
};

// Replaces <lab-ID></lab-ID> in a chapter.
export async function labCard(el) {
  const id = el.localName.slice(4);
  try {
    const lab = await load(id, 'lab.json').then(r => r.json());
    el.replaceWith(h('aside', { class: 'lab-card' },
      h('p', { class: 'lab-title' }, `Lab: ${lab.title}`),
      h('p', {}, lab.summary),
      h('p', { class: 'actions' }, h('a', { class: 'btn primary', href: href(`lab/${id}`) }, 'Open the lab'), h('span', { class: 'aside' }, `About ${lab.minutes} minutes, on your computer`))));
  } catch (e) { console.error(e); el.replaceWith(h('p', { class: 'notice' }, 'This lab could not be loaded. Reload the page to try again.')); }
}

function files(id, lab) {
  const status = h('span', { class: 'aside', role: 'status' });
  const button = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    button.disabled = true;
    status.textContent = 'Preparing the files';
    try {
      const all = await Promise.all(lab.files.map(async f => [`${id}/${f}`, new Uint8Array(await load(id, f).then(r => r.arrayBuffer()))]));
      const url = URL.createObjectURL(zip(all));
      h('a', { href: url, download: `${id}.zip` }).click();
      countEvent('lab-downloaded', id);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      status.textContent = 'Downloaded';
    } catch (e) { console.error(e); status.textContent = 'The download failed. Check your connection, then try again.'; }
    button.disabled = false;
  } }, 'Download the lab');
  return h('section', { class: 'lab-files', 'aria-label': 'Lab files' },
    h('p', { class: 'actions' }, button, status),
    h('p', { class: 'aside' }, `One ZIP file with ${lab.files.length} files. The solution is in its own folder: open it after you have tried.`));
}

export async function renderLab(c, ctx) {
  const { main, view, alive } = ctx;
  const id = c.lab;
  const header = lab => h('header', { class: 'ch-head' },
    h('p', { class: 'ch-part' }, 'Lab for ', h('a', { href: href(c.slug) }, `${c.number} ${c.title}`)),
    h('h1', { tabindex: '-1' }, lab ? lab.title : 'Lab'),
    lab && h('p', { class: 'ch-meta' }, h('span', {}, `About ${lab.minutes} minutes`), h('span', {}, 'Runs on your computer')));
  if (!main.querySelector(`[data-static="lab/${id}"]`)) main.replaceChildren(h('article', { class: 'page' }, header(), h('p', { class: 'aside', role: 'status' }, 'Loading lab')));
  let marked, lab, text;
  try { [marked, lab, text] = await Promise.all([loadMarked(), load(id, 'lab.json').then(r => r.json()), load(id, 'README.md').then(r => r.text())]); }
  catch (e) {
    console.error(e);
    if (alive()) main.replaceChildren(h('article', { class: 'page' }, header(), h('p', { class: 'notice' }, 'This lab could not be loaded. Check your connection, then try again.'),
      h('p', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: () => renderLab(c, ctx) }, 'Try again'))));
    return;
  }
  if (!alive()) return;
  document.title = `Lab: ${lab.title} · System Design Academy`;
  const body = h('div', { class: 'prose' });
  body.innerHTML = marked.parse(text); // our own file, not user input
  anchor(body);
  dress(body, c);
  // The README also works on disk, so its links to files are relative to the lab folder.
  for (const a of body.querySelectorAll('a[href]')) {
    const to = a.getAttribute('href');
    if (!/^(#|[a-z]+:)/i.test(to)) { a.setAttribute('href', `${BASE}labs/${id}/${to}`); a.download = ''; }
  }
  const toc = contents(body, `lab/${id}`, view);
  main.replaceChildren(h('div', { class: 'with-toc' },
    h('article', { class: 'page' }, header(lab), files(id, lab), toc.inline, body,
      h('nav', { class: 'pager', 'aria-label': 'Back to the chapter' }, h('a', { class: 'prev', href: href(c.slug) }, h('span', { class: 'aside' }, 'Back to the chapter'), h('span', {}, `${c.number} ${c.title}`)))),
    toc.side));
  await toc.start(ctx);
}
