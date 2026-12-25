// Search over titles and topics from the metadata. Chapter text is not searched.
import { chapters, parts } from '../curriculum/curriculum.js';

const norm = s => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}/.]+/gu, ' ').trim();
const index = chapters.map(c => ({ c, title: norm(c.title), topics: c.topics.map(t => [t, norm(t)]), part: norm(parts[c.part - 1].title) }));
const starts = (text, w) => text.startsWith(w) || text.includes(' ' + w);

/** Every word must match. Title matches rank above topics, word starts above middles. */
export function search(query, limit = 12) {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const hits = [];
  for (const e of index) {
    let score = 0, topic = null;
    const ok = words.every(w => {
      if (e.c.number === w) { score += 40; return true; }
      if (starts(e.title, w)) { score += 10; return true; }
      const t = e.topics.find(([, n]) => starts(n, w)) ?? e.topics.find(([, n]) => w.length > 2 && n.includes(w));
      if (t) { score += starts(t[1], w) ? 5 : 2; topic ??= t[0]; return true; }
      if (w.length > 2 && e.title.includes(w)) { score += 4; return true; }
      if (starts(e.part, w)) { score += 1; return true; }
      return false;
    });
    if (ok) hits.push({ chapter: e.c, topic, score });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}
