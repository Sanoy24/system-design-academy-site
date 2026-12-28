// Callouts, written in Markdown as a quote whose first line names the kind, as on GitHub:
//   > [!KEY] The core trade-off
//   > Choose when to do the work.
// KEY = the idea to keep, NOTE = good to know, WARNING = what goes wrong.
// Works on HTML text, so the app and the page files (tools/pages.mjs) show the same.
const paths = {
  key: 'M9.5 18h5M10.5 21h3M8.5 14.5a6 6 0 1 1 7 0c-.6.5-1 1.2-1 2h-5c0-.8-.4-1.5-1-2z',
  note: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
  warning: 'M12 4l9 16H3zM12 10v4.5M12 17.3h.01',
};
export const callouts = html => html.replace(/<blockquote>\s*<p>\[!(KEY|NOTE|WARNING)\] ([^\n]+)\n([\s\S]*?)<\/blockquote>/g, (_, kind, title, rest) => {
  const k = kind.toLowerCase();
  return `<aside class="callout ${k}"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[k]}"/></svg><div><p class="callout-title">${title}</p><p>${rest}</div></aside>`;
});
