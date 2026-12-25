// Log replication in Raft: a leader copies its log, commits on a majority, brings followers back and replaces entries
// that were never committed. The rules are in leader-election.js. Here elections start only when the learner presses
// Time out, and heartbeats that would change nothing are not drawn, so that one exact story can be built.
import { h } from '../app/dom.js';
import { define } from './base.js';
import { Raft, ClusterViz, NOOP, names } from './leader-election.js';

/** A cluster at rest with S1 as leader of term 1, or the state of the Raft paper's Figure 8 just before (c). */
export function start(kind = '3', noop = false, say = () => {}) {
  const sim = new Raft({ servers: kind === '3' ? 3 : 5, timers: false });
  sim.timeout(0); sim.run();
  if (kind === 'old') {
    const all = f => [2, 3, 4].forEach(i => sim[f](i));
    sim.write(); sim.run();                       // a is everywhere
    all('move');                                  // S1 and S2 are alone on side A
    sim.write(0); sim.run();                      // b reaches S2 only
    sim.crash(0);
    sim.timeout(4); sim.run();                    // S5 leads term 2 with S3 and S4
    sim.crash(2); sim.crash(3);
    sim.write(4); sim.run();                      // c stays on S5
    sim.crash(4);
    all('move');
    sim.restart(0); sim.restart(2); sim.restart(3);
    sim.timeout(0); sim.run();                    // refused: S3 and S4 voted for S5 in term 2
  }
  sim.noop = noop;
  sim.speak = say;
  return sim;
}

const FRESH = 'S1 has been elected leader of term 1. Press Write on it, then Pause and Step to follow one event at a time.';
const INTRO = { 3: FRESH, 5: FRESH, old: 'S1 led term 1 and copied b to S2 only. Then S5 led term 2, took c, and crashed before it copied c. Press Time out on S1.' };
const CELLS = 8;

class ConsensusViz extends ClusterViz {
  heading = 'Several servers, one log';
  settings = { start: '3', noop: false };
  intro = INTRO[this.settings.start];

  controls() {
    const wide = { class: 'viz-label', style: 'flex: 1 1 100%; margin: 0' };
    this.saved = h('p', wide);
    return [
      this.choice('Start with', [['3', '3 servers'], ['5', '5 servers'], ['old', 'Old entry']], this.settings.start, v => { this.settings.start = v; this.intro = INTRO[v]; this.reset(); }),
      this.choice('New leader adds', [[false, 'Nothing'], [true, 'A no-op']], this.settings.noop, v => { this.settings.noop = v; this.sim.noop = v; }),
      h('p', wide, `In a log, 2b is command b from term 2, and 2${NOOP} is a no-op. Solid green: this server knows it is committed. Dashed amber: it does not.`),
      this.saved,
    ];
  }

  inside() {
    const commit = h('span', { class: 'viz-label' });
    const cells = Array.from({ length: CELLS }, () => h('span', {}));
    const grid = h('div', { role: 'img', style: 'display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .2rem; margin-top: .4rem; font: .8125rem/1.6 var(--mono); text-align: center' }, cells);
    let shown;
    return {
      els: [commit, grid],
      fill: n => {
        const from = Math.max(0, ...this.sim.nodes.map(o => o.log.length - CELLS));
        const state = [n.name, n.commit, from, ...n.log.map(e => e.term + e.cmd)].join();
        if (state === shown) return;
        shown = state;
        commit.textContent = `Committed: ${n.commit}`;
        cells.forEach((c, k) => {
          const i = from + k, e = n.log[i], done = i < n.commit;
          c.textContent = e ? e.term + e.cmd : '\u00a0';
          c.title = `Entry ${i + 1}`;
          c.style.cssText = `border-radius: 4px; overflow: hidden; color: var(--strong); border: 1px ${!e ? 'solid var(--line)' : done ? 'solid var(--ok)' : 'dashed var(--here)'}`;
        });
        grid.setAttribute('aria-label', n.log.length ? `Log of ${n.name}: ${n.log.map((e, i) => `entry ${i + 1}, term ${e.term}, ${e.cmd === NOOP ? 'no-op' : e.cmd}${i < n.commit ? ', committed' : ''}`).join('; ')}` : `The log of ${n.name} is empty`);
      },
    };
  }

  init() {
    this.sim = start(this.settings.start, this.settings.noop, (text, kind) => this.log(text, kind));
    this.example = 0;
    this.arrange();
  }

  /** Write, write, lose a follower, write, get it back. Without a leader, a new election first. */
  next() { return example(this.sim, this.example++); }

  render() {
    super.render();
    const { told } = this.sim, text = `The client was told that these are saved: ${told.length ? names(told.slice(-CELLS)) : 'none yet'}`;
    if (this.saved.textContent !== text) this.saved.textContent = text;
  }
}

/** One example action, for Play and Step when nothing is happening. False when nothing useful is possible. */
export function example(sim, k) {
  if (!sim.able) return false;
  const l = sim.leader, side = n => sim.nodes.filter(o => o.up && o.side === n.side).length;
  if (!l || side(l) < sim.majority) {
    // The server with the best log among those that can still form a majority.
    const best = sim.nodes.filter(n => n.up && side(n) >= sim.majority)
      .sort((a, b) => sim.lastTerm(b.log) - sim.lastTerm(a.log) || b.log.length - a.log.length || b.term - a.term)[0];
    return sim.timeout(best.i);
  }
  const f = sim.others(l).at(-1);
  if (k % 5 === 2 && f.up) { sim.crash(f.i); return true; }
  if (k % 5 === 4 && !f.up) return sim.restart(f.i);
  return sim.write(l.i);
}
define('consensus', ConsensusViz);
