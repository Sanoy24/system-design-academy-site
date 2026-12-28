// Small helpers shared by the shell.
import { address } from './routes.js';

// Sets text, never HTML, so metadata cannot inject markup.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter(c => c != null && c !== false));
  return el;
}

const paths = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  close: 'M6 6l12 12M18 6L6 18',
  chapters: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  progress: 'M4 20h16M7 20v-6M12 20V9M17 20V4',
  map: 'M5 18h7l7-12M5 6h6M5 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM5 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM19 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  design: 'M4 4h6v5H4zM14 15h6v5h-6zM7 9v8.5h7',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  home: 'M4 11l8-7 8 7M6 9.5V20h4.5v-5.5h3V20H18V9.5',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2',
  cap: 'M12 5L2 10l10 5 10-5zM6 12.5V17c3 2.5 9 2.5 12 0v-4.5',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z',
  chevron: 'M9 6l6 6-6 6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
};
export function icon(name, d = paths[name]) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(svg.namespaceURI, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}
/** A small circle that fills up: how much of a chapter was read, or a tick when it is finished. */
export function ring(share, done = false) {
  const el = h('span', { class: `ring${done ? ' done' : ''}`, 'aria-hidden': 'true' });
  el.innerHTML = `<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5"/>${done ? '<path d="M7.5 12.5l3 3 6-6.5"/>' : share > 0 ? `<circle class="part" cx="12" cy="12" r="9.5" pathLength="100" stroke-dasharray="${Math.round(100 * Math.min(1, share))} 100"/>` : ''}</svg>`;
  return el;
}
export const hidden = text => h('span', { class: 'vh' }, text);
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const href = (slug, at) => address(at ? `${slug}/${at}` : slug);

let timer;
export function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(timer);
  timer = setTimeout(() => el.classList.remove('on'), 3500);
}

// The id of a heading, as links in Markdown write it: #/chapter/heading-id.
export const slugify = s => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
