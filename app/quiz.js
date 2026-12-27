// Quiz engine. The block format is described in docs/architecture.md.
// parseQuiz() and tally() are pure, so Node can test them; quizBlock() draws and saves.
import { h, icon } from './dom.js';
import { getState, updateChapter, persistent, WEAK } from './progress.js';
import { countEvent } from './stats.js';

/** Turns the text of a `quiz` block into questions. Throws with a line number or question number. */
export function parseQuiz(text) {
  const tokens = [];
  let open = null; // the token that unmarked lines continue; labels and tags are one line only
  let fence = ''; // inside a code fence, lines are kept exactly as written
  const track = s => { const f = /^\s*(~{3,}|`{3,})/.exec(s)?.[1]; if (f) fence = !fence ? f : f.startsWith(fence) ? '' : fence; };
  text.split(/\r?\n/).forEach((line, i) => {
    const m = !fence && /^([?%+\-!@=])(?:\s+(.*))?$/.exec(line);
    if (m) {
      const token = { mark: m[1], text: m[2] ?? '' };
      tokens.push(token);
      if (m[1] !== '%' && m[1] !== '@') open = token;
      track(token.text);
    } else if (open) {
      open.text += `\n${fence ? line : line.replace(/^ {2}/, '')}`;
      track(line);
    } else if (line.trim()) throw new Error(`quiz line ${i + 1}: start with "? question"`);
  });

  const questions = [];
  for (const { mark, text: raw } of tokens) {
    const value = raw.trim();
    if (mark === '?') { questions.push({ q: value, kind: '', tag: '', hints: [], options: [], answer: '' }); continue; }
    const q = questions.at(-1);
    if (!q) throw new Error('quiz: start with "? question"');
    if (mark === '%') q.kind = value;
    else if (mark === '@') q.tag = value;
    else if (mark === '!') q.hints.push(value);
    else if (mark === '=') q.answer = value;
    else {
      const [option, ...why] = value.split(/\s+::\s+/);
      q.options.push({ text: option, why: why.join(' :: '), right: mark === '+' });
    }
  }

  if (!questions.length) throw new Error('quiz: no questions');
  questions.forEach((q, i) => {
    const fail = why => { throw new Error(`quiz question ${i + 1}: ${why}`); };
    if (!q.q) fail('has no text');
    if (q.answer) { if (q.options.length) fail('has both options and a model answer'); return; }
    if (q.options.length < 2) fail('needs at least two options, or a "= model answer"');
    if (q.options.filter(o => o.right).length !== 1) fail('needs exactly one "+" option');
    if (q.options.some(o => !o.text || !o.why)) fail('every option needs ":: why"');
  });
  return questions;
}

/** The saved form of an attempt. `results[i]` is true when question i was right first time. */
export function tally(questions, results) {
  const tags = {};
  questions.forEach((q, i) => {
    if (!q.tag) return;
    const t = (tags[q.tag] ??= [0, 0]);
    t[0] += results[i] ? 1 : 0;
    t[1]++;
  });
  return { right: results.filter(Boolean).length, total: questions.length, tags };
}

// ---- drawing ----

function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

function hints(q, rich) {
  if (!q.hints.length) return {};
  const list = h('div', { class: 'q-hints', 'aria-live': 'polite' });
  let shown = 0;
  const button = h('button', { type: 'button', class: 'btn quiet', onclick: () => {
    list.append(h('div', { class: 'q-hint' }, h('strong', {}, 'Hint'), rich(q.hints[shown++])));
    if (shown === q.hints.length) button.hidden = true; else button.textContent = 'Another hint';
  } }, 'Show a hint');
  return { list, button };
}

/** One question. Calls score(right) once, on the first check or self-mark. */
function question(q, i, total, name, rich, score) {
  const id = `${name}-q${i}`;
  const status = h('p', { class: 'q-status', role: 'status', tabindex: '-1' });
  const say = (text, good) => { status.textContent = text; status.dataset.good = good; status.focus({ preventScroll: true }); };
  const hint = hints(q, rich);
  const box = h('section', { class: 'q', 'aria-labelledby': `${id}-n` },
    h('p', { class: 'q-num', id: `${id}-n` }, `Question ${i + 1} of ${total}`, q.kind && h('span', {}, q.kind)),
    h('div', { class: 'q-text', id: `${id}-text` }, rich(q.q)));
  const finish = right => { box.dataset.result = right ? 'right' : 'missed'; if (hint.button) hint.button.hidden = true; };

  if (q.answer) {
    const input = h('textarea', { rows: '4', 'aria-label': `Your answer to question ${i + 1}`, placeholder: 'Write your answer first, in your own words.',
      oninput: () => { compare.disabled = !input.value.trim(); } });
    const compare = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: () => {
      input.readOnly = true;
      compare.hidden = true;
      if (hint.button) hint.button.hidden = true;
      model.hidden = false;
      mark.hidden = false;
      say('Compare your answer with the model answer, then mark yourself.', '');
    } }, 'Compare with model answer');
    const model = h('div', { class: 'q-model', hidden: true }, h('p', {}, 'Model answer'), rich(q.answer));
    const judge = right => { mark.hidden = true; finish(right); say(right ? 'Marked as right.' : 'Marked as missed.', String(right)); score(right); };
    const mark = h('div', { class: 'actions', hidden: true },
      h('button', { type: 'button', class: 'btn', onclick: () => judge(true) }, 'I had the key points'),
      h('button', { type: 'button', class: 'btn', onclick: () => judge(false) }, 'I missed something'));
    box.append(input, hint.list ?? '', h('div', { class: 'actions' }, compare, hint.button), model, status, mark);
    return box;
  }

  let picked = null, attempts = 0, scored = false;
  const rows = shuffle(q.options).map(o => {
    const radio = h('input', { type: 'radio', name: id, onchange: () => { picked = row; check.disabled = false; } });
    const why = h('div', { class: 'why', hidden: true }, rich(o.why, true));
    const verdict = h('span', { class: 'verdict', hidden: true }, icon(o.right ? 'check' : 'close'), o.right ? 'Correct answer' : 'Not this one');
    const row = { o, radio, el: h('li', { role: 'presentation' }, h('label', {}, radio, h('span', {}, rich(o.text, true))), verdict, why) };
    return row;
  });
  const open = (row) => { row.el.dataset.right = row.o.right; row.el.querySelector('.verdict').hidden = false; row.el.querySelector('.why').hidden = false; row.radio.disabled = true; };
  const settle = right => {
    rows.forEach(open);
    finish(right);
    check.hidden = true;
    reveal.hidden = true;
  };
  const record = right => { if (!scored) { scored = true; score(right); } };
  const check = h('button', { type: 'button', class: 'btn primary', disabled: true, onclick: () => {
    const row = picked, right = row.o.right;
    attempts++;
    if (right) {
      settle(attempts === 1);
      say(attempts === 1 ? 'Correct.' : 'Correct. Only a first try counts toward the score.', 'true');
    } else {
      open(row);
      row.radio.checked = false;
      picked = null;
      check.disabled = true;
      reveal.hidden = false;
      say('Not quite. Read why below, then try another.', 'false');
    }
    record(right);
  } }, 'Check answer');
  const reveal = h('button', { type: 'button', class: 'btn quiet', hidden: true, onclick: () => { settle(false); say('Here is the answer, with the reason for each option.', ''); } }, 'Show the answer');
  box.append(h('ul', { class: 'options', role: 'radiogroup', 'aria-labelledby': `${id}-text` }, rows.map(r => r.el)),
    hint.list ?? '', h('div', { class: 'actions' }, check, hint.button, reveal), status);
  return box;
}

const day = at => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });

/**
 * The whole quiz of a chapter. `rich(markdown, inline)` returns a rendered element.
 * The attempt is saved once every question has a score.
 */
export function quizBlock(questions, slug, rich) {
  const root = h('div', { class: 'quiz' });
  const total = questions.length;
  const start = () => {
    const results = new Array(total);
    let answered = 0;
    const summary = h('div', { class: 'q-summary' });
    const progress = h('p', {}, `0 of ${total} answered. Your score is saved when you have answered all of them.`);
    summary.append(progress);
    const score = i => right => {
      results[i] = right;
      if (++answered < total) { progress.textContent = `${answered} of ${total} answered. Your score is saved when you have answered all of them.`; return; }
      const attempt = tally(questions, results);
      updateChapter(slug, p => { p.quiz = { at: Date.now(), ...attempt }; });
      countEvent('quiz-finished', slug);
      const weak = Object.entries(attempt.tags).filter(([, [r, n]]) => r / n < WEAK).map(([t]) => t);
      summary.replaceChildren(
        h('p', { class: 'q-score', role: 'status' }, `${attempt.right} of ${total} right first time`),
        h('p', {}, weak.length ? `Worth another look: ${weak.join(', ')}.` : attempt.right === total ? 'Every one. Nothing to go over.' : 'Read the explanations for the ones you missed.'),
        h('p', { class: 'aside' }, persistent ? 'Saved in this browser.' : 'This browser is blocking storage, so the score lasts only until you close the page.'),
        h('p', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: () => { start(); const first = root.querySelector('.q'); first.tabIndex = -1; first.focus(); } }, 'Try the quiz again')));
    };
    const last = getState().chapters[slug]?.quiz;
    root.replaceChildren(
      h('p', { class: 'q-intro' }, 'Answer before you look. Only your first try on each question counts.',
        last && ` Last attempt: ${last.right} of ${last.total}, on ${day(last.at)}.`),
      ...questions.map((q, i) => question(q, i, total, `quiz-${slug}`, rich, score(i))), summary);
  };
  start();
  return root;
}
