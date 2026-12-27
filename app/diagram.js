// Mermaid diagrams, coloured from the CSS theme. The library loads only when a diagram is present.
import { h } from './dom.js';

let ready, n = 0;
const load = () => (ready ??= new Promise((ok, fail) => {
  const s = h('script', { src: new URL('../vendor/mermaid.min.js', import.meta.url).href, onload: () => ok(globalThis.mermaid), onerror: () => { ready = null; s.remove(); fail(new Error('mermaid did not load')); } });
  document.head.append(s);
}));

function config() {
  const css = getComputedStyle(document.documentElement);
  const v = name => css.getPropertyValue(name).trim();
  return {
    startOnLoad: false, securityLevel: 'strict', theme: 'base', fontFamily: v('--sans'),
    flowchart: { useMaxWidth: false, padding: 12, nodeSpacing: 36, rankSpacing: 44 },
    sequence: { useMaxWidth: false, mirrorActors: false, width: 130, actorMargin: 40, diagramMarginX: 8, messageFontSize: 15, actorFontSize: 16, noteFontSize: 15 },
    state: { useMaxWidth: false }, er: { useMaxWidth: false },
    themeVariables: {
      darkMode: document.documentElement.dataset.theme !== 'light', fontSize: '16px', fontFamily: v('--sans'),
      background: v('--surface'), mainBkg: v('--raised'), primaryColor: v('--raised'), primaryTextColor: v('--strong'), primaryBorderColor: v('--edge'),
      secondaryColor: v('--surface'), tertiaryColor: v('--surface'), lineColor: v('--muted'), textColor: v('--text'),
      clusterBkg: v('--bg'), clusterBorder: v('--line'), edgeLabelBackground: v('--surface'), titleColor: v('--text'),
      actorBkg: v('--raised'), actorBorder: v('--edge'), actorTextColor: v('--strong'), actorLineColor: v('--edge'), signalColor: v('--muted'), signalTextColor: v('--text'),
      noteBkgColor: v('--surface'), noteBorderColor: v('--here'), noteTextColor: v('--text'), activationBkgColor: v('--edge'), activationBorderColor: v('--muted'),
      labelBoxBkgColor: v('--raised'), labelBoxBorderColor: v('--edge'), labelTextColor: v('--strong'), loopTextColor: v('--text'),
    },
  };
}

// Shrinks a wide diagram to its box, but never so far that labels get hard to read. Past that it scrolls.
const SMALLEST = 0.8;
function fit(box) {
  const svg = box.querySelector(':scope > svg');
  if (!svg) return;
  const css = getComputedStyle(box);
  // clientWidth is rounded: on a scaled screen it can be a little more than there is, which would show a scrollbar.
  const room = box.clientWidth - 1 - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
  const natural = svg.viewBox.baseVal.width;
  if (!natural || room <= 0) return;
  const width = Math.max(natural * SMALLEST, Math.min(natural, room));
  svg.removeAttribute('height');
  svg.style.width = `${width}px`;
  svg.style.maxWidth = 'none';
  box.nextElementSibling.hidden = width <= room + 1;
}
const sizes = new ResizeObserver(entries => entries.forEach(e => fit(e.target)));

// One at a time: mermaid keeps global state while it renders.
let queue = Promise.resolve();
function draw(box, source) {
  queue = queue.then(async () => {
    if (!box.isConnected) return;
    try {
      const mermaid = await load();
      await document.fonts.ready; // labels are measured, so the font must be there first
      mermaid.initialize(config());
      const { svg } = await mermaid.render(`diagram-${++n}`, source);
      box.innerHTML = svg;
      const heads = [...(box.closest('.prose')?.querySelectorAll('h2, h3') ?? [])].filter(x => x.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING);
      box.firstElementChild.setAttribute('aria-label', `Diagram: ${heads.at(-1)?.textContent ?? 'explained in the text below'}`);
      fit(box);
    } catch (e) {
      console.error(e);
      box.replaceChildren(h('p', { class: 'aside' }, 'This diagram could not be drawn. Its source:'), h('pre', {}, source));
    }
  });
}

export function renderDiagram(pre) {
  const source = pre.textContent;
  const box = h('div', { class: 'diagram', tabindex: '0', role: 'group', 'aria-label': 'Diagram, explained in the text below' });
  pre.replaceWith(h('figure', { class: 'diagram-box' }, box, h('figcaption', { hidden: true }, 'Scroll sideways to see the whole diagram')));
  sizes.observe(box);
  box.source = source;
  queueMicrotask(() => setTimeout(() => draw(box, source)));
}

document.addEventListener('themechange', () => document.querySelectorAll('.diagram').forEach(b => b.source && draw(b, b.source)));
