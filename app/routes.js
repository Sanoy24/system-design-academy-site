// Page addresses. Inside the app a page is named by a route: '' (home), 'map/SLUG', 'progress', 'SLUG/HEADING',
// 'lab/ID/HEADING', 'design/ID/STEP'. Its address has a real path for the page, and a # for the place in it:
// BASE + 'SLUG/#HEADING'. Markdown writes links as #/ROUTE, which was also the form of the old addresses.
export const BASE = new URL('..', import.meta.url).href;

export function address(route, base = BASE) {
  const words = route.split('/').filter(Boolean);
  const page = words.splice(0, words[0] === 'lab' ? 2 : 1);
  return base + page.map(w => `${w}/`).join('') + (words.length ? `#${words.join('/')}` : '');
}

/** The route of an address, or null if it is outside the site. */
export function routeOf(url, base = BASE) {
  const u = new URL(url), b = new URL(base);
  if (u.origin !== b.origin || !u.pathname.startsWith(b.pathname)) return null;
  try {
    const hash = decodeURIComponent(u.hash.slice(1));
    const words = hash.startsWith('/') ? [hash] : [decodeURIComponent(u.pathname.slice(b.pathname.length)).replace(/(^|\/)index\.html$/, ''), hash];
    return words.join('/').split('/').filter(Boolean).join('/').replace(/^dashboard(?=\/|$)/, 'progress');
  } catch { return ''; }
}

/** Opens a page of the app. The router in main.js listens to popstate. */
export function go(route, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', address(route));
  queueMicrotask(() => dispatchEvent(new PopStateEvent('popstate')));
}
