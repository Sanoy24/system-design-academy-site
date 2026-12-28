// The only module that touches localStorage. Pure functions take a state, so Node can test them.
import { cleanDesigns } from './design.js';

const KEY = 'sda.v1';
const DAY = 86400000;
const REVISE_AFTER = [3, 14, 45]; // days since the chapter was finished or last quizzed
export const MASTERED = 0.8;
export const WEAK = 0.6;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const count = v => (Number.isFinite(v) && v >= 0 ? v : 0);

/** Returns a safe state from any parsed JSON: wrong types are dropped, not trusted. */
export function clean(raw) {
  const s = isObj(raw) ? raw : {};
  const chapters = {};
  for (const [slug, c] of Object.entries(isObj(s.chapters) ? s.chapters : {})) {
    if (!isObj(c) || !/^[a-z0-9-]+$/.test(slug)) continue;
    const out = { done: count(c.done), checks: Array.isArray(c.checks) ? c.checks.filter(x => typeof x === 'string') : [] };
    if (typeof c.at === 'string') out.at = c.at;
    if (Array.isArray(c.read)) out.read = c.read.filter(x => typeof x === 'string'); // ids of the sections read
    if (count(c.share)) out.share = Math.min(1, c.share); // and their share of the chapter
    if (isObj(c.quiz)) {
      const tags = {};
      for (const [t, v] of Object.entries(isObj(c.quiz.tags) ? c.quiz.tags : {}))
        if (Array.isArray(v) && count(v[1])) tags[t] = [Math.min(count(v[0]), v[1]), v[1]];
      const total = count(c.quiz.total);
      if (total) out.quiz = { at: count(c.quiz.at), right: Math.min(count(c.quiz.right), total), total, tags };
    }
    chapters[slug] = out;
  }
  return {
    current: typeof s.current === 'string' ? s.current : null,
    theme: s.theme === 'light' ? 'light' : 'dark',
    chapters,
    designs: cleanDesigns(s.designs),
  };
}

/** unwritten | done | open | locked */
export function statusOf(chapter, state) {
  if (!chapter.done) return 'unwritten';
  if (state.chapters[chapter.slug]?.done) return 'done';
  return chapter.needs.every(n => state.chapters[n]?.done) ? 'open' : 'locked';
}

/** Everything the Progress page reports, from the latest quiz attempt of each chapter. */
export function insights(state, chapters, now = Date.now()) {
  const written = chapters.filter(c => c.done);
  const finished = written.filter(c => state.chapters[c.slug]?.done);
  const tags = {};
  const quizzes = [];
  const revise = [];
  for (const c of written) {
    const p = state.chapters[c.slug];
    if (!p) continue;
    const weak = [];
    if (p.quiz) {
      quizzes.push({ chapter: c, right: p.quiz.right, total: p.quiz.total, at: p.quiz.at });
      for (const [t, [right, total]] of Object.entries(p.quiz.tags)) {
        const e = (tags[t] ??= { topic: t, right: 0, total: 0, chapters: [] });
        e.right += right; e.total += total; e.chapters.push(c);
        if (right / total < WEAK) weak.push(t);
      }
    }
    if (weak.length) { revise.push({ chapter: c, reason: 'weak', topics: weak }); continue; }
    if (!p.done) continue;
    // The gap grows with the quiz score: a shaky chapter comes back sooner.
    const score = p.quiz ? p.quiz.right / p.quiz.total : 0;
    const gap = REVISE_AFTER[score >= 0.9 ? 2 : score >= MASTERED ? 1 : 0];
    const days = Math.floor((now - Math.max(p.done, p.quiz?.at ?? 0)) / DAY);
    if (days >= gap) revise.push({ chapter: c, reason: 'time', days });
  }
  const topics = Object.values(tags);
  const score = t => t.right / t.total;
  return {
    written, finished, quizzes, revise,
    mastered: topics.filter(t => score(t) >= MASTERED).sort((a, b) => score(b) - score(a)),
    weak: topics.filter(t => score(t) < WEAK).sort((a, b) => score(a) - score(b)),
    right: quizzes.reduce((n, q) => n + q.right, 0),
    total: quizzes.reduce((n, q) => n + q.total, 0),
    next: written.find(c => statusOf(c, state) === 'open') ?? null,
  };
}

// ---- storage ----

let memory = clean(null);
export let persistent = true; // false when the browser blocks storage
const listeners = new Set();

function read() {
  if (!persistent) return memory;
  try { return clean(JSON.parse(localStorage.getItem(KEY))); }
  catch (e) {
    if (!(e instanceof SyntaxError)) persistent = false;
    return memory;
  }
}

export const getState = () => (memory = read());
export const onChange = fn => { listeners.add(fn); };
const emit = () => listeners.forEach(fn => fn(memory));

/** Re-reads before writing, so a second tab's changes are not overwritten. */
export function update(change) {
  const s = getState();
  change(s);
  memory = s;
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { persistent = false; }
  emit();
}
export function updateChapter(slug, change) {
  update(s => change((s.chapters[slug] ??= { done: 0, checks: [] })));
}

export const exportText = () => JSON.stringify({ app: 'system-design-academy', version: 1, ...getState() }, null, 2);

/** Throws an Error with a message for the learner when the file is not a progress file. */
export function importText(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('That file is not valid JSON.'); }
  if (!isObj(raw) || raw.app !== 'system-design-academy' || !isObj(raw.chapters))
    throw new Error('That file is not a System Design Academy progress file.');
  const next = clean(raw);
  update(s => Object.assign(s, next));
}
export const reset = () => update(s => Object.assign(s, clean({ theme: s.theme })));

globalThis.addEventListener?.('storage', e => { if (e.key === KEY || e.key === null) { getState(); emit(); } });
