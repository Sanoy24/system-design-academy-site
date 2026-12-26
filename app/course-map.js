// Where each chapter sits on the course map, and which way leads to it. Logic only, so Node can test it; map.js draws it.
import { chapters, bySlug } from '../curriculum/curriculum.js';

/** Every direct and indirect prerequisite. */
export function ancestors(slug, found = new Set()) {
  for (const n of bySlug[slug].needs) if (!found.has(n)) { found.add(n); ancestors(n, found); }
  return found;
}
const before = Object.fromEntries(chapters.map(c => [c.slug, ancestors(c.slug)]));

/** Column of each chapter, from 0. Everything a chapter needs is in a column to its left. A part is a line, with one chapter to a column. */
export const column = {};
{
  const taken = new Set();
  const put = c => {
    if (c.slug in column) return;
    c.needs.forEach(n => put(bySlug[n]));
    let x = Math.max(-1, ...c.needs.map(n => column[n])) + 1;
    while (taken.has(`${c.part}:${x}`)) x++;
    taken.add(`${c.part}:${x}`);
    column[c.slug] = x;
  };
  chapters.forEach(put);
}
export const COLUMNS = Math.max(...Object.values(column)) + 1;

/** The way to a chapter: stops in reading order, and the links between them without the ones a longer way already covers. */
export function routeTo(slug) {
  const stops = chapters.filter(c => c.slug === slug || before[slug].has(c.slug));
  const links = stops.flatMap(c => c.needs.filter(n => !c.needs.some(m => m !== n && before[m].has(n))).map(n => [n, c.slug]));
  return { stops, links };
}
/** How many later chapters build on this one. */
export const opens = slug => chapters.filter(c => before[c.slug].has(slug)).length;
