// Anonymous visitor counts with GoatCounter: no cookies, and nothing that identifies a person.
// Sends the page, its title, the site a visitor came from and the screen width, and three actions: chapter finished, quiz finished, lab downloaded.
// Never send progress, scores, designs or anything a learner typed.
import { BASE } from './routes.js';

export const CODE = 'system-design-academy'; // the name before .goatcounter.com. Empty: nothing is loaded or sent.
export const HOME = 'https://sanoy24.github.io/system-design-academy-site/'; // copies of the site elsewhere are not counted

// The reader's choice, in this browser. The name is GoatCounter's own, so its script obeys it too. It is not part of the progress, so erasing or importing that does not change it.
const KEY = 'skipgc';
let refused = false; // for a browser that blocks storage: the choice lasts until the page is closed
export function optedOut() {
  try { return refused || localStorage.getItem(KEY) === 't'; } catch { return refused; }
}
/** Returns false if the choice could not be saved. */
export function setOptOut(out) {
  refused = out;
  try { if (out) localStorage.setItem(KEY, 't'); else localStorage.removeItem(KEY); return true; } catch { return false; }
}

let ready;
const load = () => (ready ??= new Promise((ok, fail) => {
  window.goatcounter = { no_onload: true, no_events: true, endpoint: `https://${CODE}.goatcounter.com/count` };
  const s = document.createElement('script');
  s.src = new URL('../vendor/goatcounter.js', import.meta.url).href;
  s.onload = () => ok(window.goatcounter);
  s.onerror = fail; // an ad blocker, for example. The site works the same without it.
  document.head.append(s);
}));
const visible = () => new Promise(ok => {
  const look = () => { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', look); ok(); } };
  document.addEventListener('visibilitychange', look);
  look();
});
const send = async data => {
  if (!CODE || BASE !== HOME || optedOut()) return;
  try { await visible(); const counter = await load(); if (!optedOut()) counter.count(data); } catch { /* counting must never disturb a reader */ }
};

let first = true;
/** Counts a page. The path is given, because the canonical link in the page file stays that of the first page. */
export function countPage(path) {
  const data = { path: `/${path}${path && '/'}`, title: document.title };
  if (!first) data.referrer = ''; // only the first page has a visitor from outside
  first = false;
  send(data);
}

/** Counts an action, such as countEvent('chapter-finished', 'dns'). */
export const countEvent = (action, id) => send({ path: `${action}-${id}`, title: `${action.replaceAll('-', ' ')}: ${id}`, event: true });
