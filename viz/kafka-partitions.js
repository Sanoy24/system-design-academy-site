// A producer, one Kafka topic of 2 to 4 partitions and consumer groups: keys, offsets, lag,
// rebalances, replay and retention. Simplified on purpose:
// - The key hash is a small one of our own, not Kafka's murmur2.
// - Without a key, partitions take turns, BATCH records each. A real producer sticks to a partition
//   until batch.size bytes and chooses the next one itself.
// - Assignment is the range rule with an eager rebalance, as with the classic protocol and default
//   assignors of Kafka 4.4: all consumers give up all partitions, then get new ones. Members are
//   sorted by name here (C1, C2, ...). Real member ids are generated.
// - A consumer handles one record at a time, and commits like the Java client: it saves the offset
//   after the last finished record, on a timer, before a rebalance and when it closes.
// The network takes no time. The moving labels only show what went where.
// Times (commit, crash detection, retention) run only while the simulation runs.
import { h } from '../app/dom.js';
import { Viz, define } from './base.js';

export const MOST = 4, BATCH = 3, FULL = 30, DETECT = 4, COMMIT_EVERY = 5, KEEP = 20, SLOW = 4;
export const RATE = 2, WORK = 1;
const FLY = 0.45, EPS = 1e-9, SHOWN = 6;
const SPREAD = ['ann', 'bob', 'cat', 'dan', 'eve', 'sam'];
const HOT = ['ann', 'ann', 'bob', 'ann', 'ann', 'cat'];

/** The partition of a key. A simple hash for the simulation, not Kafka's. */
export function partitionOf(key, count) {
  let x = 0;
  for (const ch of key) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return x % count;
}

const and = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const range = (from, to) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);
const offsets = list => (list.length > 3 && list.at(-1) - list[0] === list.length - 1
  ? `offsets ${list[0]} to ${list.at(-1)}` : `offset${list.length === 1 ? '' : 's'} ${and(list)}`);
export const label = r => (r.key ? `${r.key} ${r.n}` : `#${r.n}`);
const seconds = s => Math.max(0, Math.ceil(s - EPS));

/**
 * The simulation, with no drawing. keys: 'spread', 'hot' or 'none'. commit: 'auto' (every
 * COMMIT_EVERY s) or 'each' (after every record). reset: auto.offset.reset, 'latest' or 'earliest'.
 * retention: seconds, or 0 for the 7 day default, which never comes here. say(text, kind).
 */
export class KafkaPartitions {
  constructor({ partitions = 3, consumers = 2, keys = 'spread', commit = 'auto', reset = 'latest', retention = 0, slow = [] } = {}, say = () => {}) {
    Object.assign(this, { keys, commit, reset, retention, say });
    this.now = 0;
    this.sent = 0; // records sent so far
    this.keyed = {}; // how many records each key has had
    this.unkeyed = 0; // records sent without a key, which decides their partition
    this.stream = false;
    this.until = 0;
    this.flights = [];
    this.partitions = range(0, partitions).map(() => ({ records: [], start: 0, end: 0 }));
    this.groups = [];
    // Billing has run before, on the empty topic: it has committed offset 0 everywhere.
    const g = this.group('Billing', 'C', 0);
    for (let i = 0; i < consumers; i++) g.consumers.push(this.create(g, i, slow.includes(i)));
    this.assign(g);
  }

  group(name, letter, committed) {
    const g = { name, letter, consumers: [], rebalancing: false, seen: new Set(), skipped: new Set(), twice: 0, at: this.partitions.map(() => this.cursor(committed)) };
    this.groups.push(g);
    return g;
  }

  /** What a group knows about a partition. pos: next to read. done: next after the last finished. */
  cursor(committed = null) { return { owner: null, pos: committed ?? 0, done: committed ?? 0, committed }; }

  create(g, i, slow = false) {
    return { i, name: `${g.letter}${i + 1}`, up: true, slow, job: null, leaving: null, detect: null, due: null, turn: -1, count: 0 };
  }

  // ---- questions ----
  live(g) { return g.consumers.filter(c => c.up); }
  owned(g, c) { return range(0, this.partitions.length).filter(p => g.at[p].owner === c); }
  /** End offset minus committed offset, or null when the group has committed nothing there. */
  lag(g, p) { return g.at[p].committed === null ? null : this.partitions[p].end - g.at[p].committed; }
  unfinished(g) { return this.partitions.reduce((n, part, p) => n + part.records.filter(r => r.o >= g.at[p].done).length, 0); }
  dirty(g, c) { return this.owned(g, c).some(p => g.at[p].committed !== g.at[p].done); }
  time(c) { return WORK * (c.slow ? SLOW : 1); }
  get consumers() { return this.groups.flatMap(g => g.consumers); }

  get busy() {
    return this.stream || this.flights.length > 0
      || this.consumers.some(c => c.job || c.detect !== null || c.due !== null)
      || (this.retention > 0 && this.partitions.some(p => p.records.length));
  }

  fly(from, to, text, kind, after = 0) {
    if (this.flights.length < 12) this.flights.push({ from, to, text, kind, age: -after });
  }

  tell(said, kind = '') { if (said.length) this.say(said.join(' '), kind); }

  // ---- producer ----
  produce() {
    const mine = this.keys === 'none' ? null : (this.keys === 'hot' ? HOT : SPREAD)[this.sent % 6];
    const p = mine ? partitionOf(mine, this.partitions.length) : Math.floor(this.unkeyed++ / BATCH) % this.partitions.length;
    this.sent++;
    const n = mine ? (this.keyed[mine] = (this.keyed[mine] ?? 0) + 1) : this.sent;
    const part = this.partitions[p], r = { o: part.end++, key: mine, n, at: this.now };
    part.records.push(r);
    return { p, r };
  }

  publish(count) {
    const list = range(0, count).map(() => this.produce());
    const by = this.partitions.map((_, p) => list.filter(x => x.p === p)).map((l, p) => ({ p, l })).filter(x => x.l.length);
    for (const { p, l } of by) this.fly('producer', `p${p}`, l.length > 1 ? `${l.length} records` : label(l[0].r), 'ask');
    const what = and(by.map(({ p, l }) => `${and(l.map(x => label(x.r)))} to P${p}`));
    const why = this.keys === 'none' ? `No key: the producer fills one partition for a while (${BATCH} records here), then moves on.`
      : count > 1 ? 'The key decides: the same key goes to the same partition.'
        : `The hash of the key "${list[0].r.key}" picks the partition.`;
    return `The producer appends ${what}. ${why}`;
  }

  send(count = 1) { this.tell([this.publish(count), ...this.settle()]); }

  setStream(on) {
    if (on === this.stream) return;
    if (on && this.unfinished(this.groups[0]) >= FULL) {
      this.say(`The stream does not start: Billing has ${FULL} or more records to finish. Let it work first.`, 'bad');
      return;
    }
    this.stream = on;
    this.until = 0;
    this.say(on ? `The producer starts a stream: ${RATE} records a second.` : 'The producer stops its stream.', '');
  }

  setKeys(keys) {
    this.keys = keys;
    this.say({ spread: 'From now on: six keys in turn, so each gets the same share.', hot: 'From now on: 4 records in every 6 have the key "ann". That is a hot key.', none: 'From now on: records have no key.' }[keys], '');
  }

  addPartition() {
    if (this.partitions.length >= MOST) return;
    const before = this.partitions.length;
    this.partitions.push({ records: [], start: 0, end: 0 });
    for (const g of this.groups) g.at.push(this.cursor());
    const moved = SPREAD.filter(k => partitionOf(k, before) !== partitionOf(k, before + 1));
    const said = [`The topic now has ${before + 1} partitions. Old records stay where they are.`,
      `New records of ${and(moved.map(k => `"${k}" (P${partitionOf(k, before)} to P${partitionOf(k, before + 1)})`))} go to another partition.`,
      'In a real group, consumers notice a new partition some time later. Here they notice at once.'];
    for (const g of this.groups) said.push(...this.rebalance(g));
    this.tell([...said, ...this.settle()], 'bad');
  }

  // ---- settings ----
  setReset(reset) {
    this.reset = reset;
    this.say(`auto.offset.reset is now ${reset}. It is used only when a group has no committed offset, or its offset points at a removed record.`, '');
  }

  setRetention(seconds) {
    this.retention = seconds;
    const said = [seconds ? `Retention is now ${seconds} s (an example). Older records are removed, read or not.` : 'Retention is now 7 days, the default. Nothing here lives that long.'];
    this.tell([...said, ...this.expire(), ...this.settle()]);
  }

  // ---- the broker ----
  /** Removes records older than the retention time. */
  expire() {
    if (!this.retention) return [];
    const said = [];
    this.partitions.forEach((part, p) => {
      const old = part.records.filter(r => this.now - r.at >= this.retention - EPS);
      if (!old.length) return;
      part.records.splice(0, old.length);
      part.start = old.at(-1).o + 1;
      const unread = this.groups.map(g => ({ g, n: old.filter(r => r.o >= g.at[p].done && !g.seen.has(`${p}:${r.o}`)).length })).filter(x => x.n);
      said.push(`Retention removes ${offsets(old.map(r => r.o))} from P${p}.`
        + unread.map(x => ` ${x.g.name} had not finished ${x.n === old.length ? (x.n === 1 ? 'it' : 'any of them') : `${x.n} of them`}.`).join(''));
    });
    return said;
  }

  /** Puts a group at its starting offset where it has no usable one. Returns sentences about it. */
  resetTo(g, list, why) {
    if (!list.length) return [];
    const starts = [], skips = [];
    for (const p of list) {
      const part = this.partitions[p], a = g.at[p];
      const to = this.reset === 'earliest' ? part.start : part.end;
      const skipped = part.records.filter(r => r.o >= a.done && r.o < to && !g.seen.has(`${p}:${r.o}`));
      for (let o = a.done; o < to; o++) if (!g.seen.has(`${p}:${o}`)) g.skipped.add(`${p}:${o}`);
      a.pos = a.done = to;
      starts.push(`P${p} at offset ${to}`);
      if (skipped.length) skips.push(`${offsets(skipped.map(r => r.o))} of P${p}`);
    }
    return [`${g.name} ${why} for ${and(list.map(p => `P${p}`))}, so auto.offset.reset (${this.reset}) applies: it starts ${and(starts)}.`,
      ...(skips.length ? [`It skips records still in the log: ${and(skips)}.`] : [])];
  }

  // ---- the group ----
  /** Starts a rebalance. No consumer takes a new record until it is over. */
  rebalance(g) {
    if (g.rebalancing) return [];
    g.rebalancing = true;
    const busy = this.live(g).filter(c => c.job);
    return [`${g.name} rebalances: every consumer stops taking records.`
      + (busy.length ? ` ${and(busy.map(c => c.name))} first ${busy.length === 1 ? 'finishes its' : 'finish their'} record in hand.` : '')];
  }

  /** Saves the offsets of finished records. Returns "P0: 3" for each that changed. */
  save(g, c, parts = this.owned(g, c)) {
    c.due = null;
    return parts.filter(p => g.at[p].committed !== g.at[p].done).map(p => {
      g.at[p].committed = g.at[p].done;
      this.fly(c.name, `p${p}`, `commit ${g.at[p].done}`, 'answer');
      return `P${p}: ${g.at[p].done}`;
    });
  }

  /** Ends a rebalance: live consumers commit and give up everything, then partitions are dealt. */
  assign(g) {
    const said = [];
    for (const c of this.live(g)) {
      if (this.commit === 'auto' && this.sent) {
        const saved = this.save(g, c);
        if (saved.length) said.push(`Before giving up its partitions, ${c.name} commits ${and(saved)}.`);
      }
      if (c.leaving) c.up = false;
    }
    g.consumers = g.consumers.filter(c => c.leaving !== 'remove');
    for (const c of g.consumers) { c.leaving = null; c.detect = null; c.due = null; }
    const members = this.live(g), count = this.partitions.length;
    g.rebalancing = false;
    let p = 0;
    for (const a of g.at) a.owner = null;
    members.forEach((c, i) => {
      for (let k = Math.floor(count / members.length) + (i < count % members.length ? 1 : 0); k > 0; k--) g.at[p++].owner = c;
    });
    if (!members.length) {
      for (const a of g.at) a.pos = a.done = a.committed ?? a.done;
      said.push(`${g.name} has no running consumer. Records wait in the log.`);
      return said;
    }
    said.push(`Range assignment: ${members.map(c => `${c.name} gets ${and(this.owned(g, c).map(x => `P${x}`)) || 'nothing and is idle'}`).join(', ')}.`);
    const resume = [], again = [];
    const fresh = range(0, count).filter(n => g.at[n].committed === null);
    said.push(...this.resetTo(g, fresh, 'has no committed offset'));
    g.at.forEach((a, n) => {
      if (a.committed !== null) {
        a.pos = a.done = a.committed;
        resume.push(`P${n} at ${a.pos}`);
      }
      const redo = this.partitions[n].records.filter(r => r.o >= a.pos && g.seen.has(`${n}:${r.o}`)).map(r => r.o);
      if (redo.length) again.push(`${offsets(redo)} of P${n}`);
    });
    if (resume.length) said.push(`Reading goes on from the committed offsets: ${and(resume)}.`);
    if (again.length) said.push(`Processed before, and about to be processed again: ${and(again)}.`);
    return said;
  }

  /** Finishes what can happen with no time passing: rebalances and reads. */
  settle() {
    const said = [];
    for (const g of this.groups) {
      if (g.rebalancing && !this.live(g).some(c => c.job)) said.push(...this.assign(g));
      if (!g.rebalancing) said.push(...this.read(g));
      for (const c of g.consumers) if (this.commit === 'auto' && c.up && c.due === null && this.dirty(g, c)) c.due = COMMIT_EVERY;
    }
    return said;
  }

  /** Every free consumer takes the next record of one of its partitions. */
  read(g) {
    const said = [], took = [];
    for (const c of this.live(g)) {
      if (c.job) continue; // it asks for more after the record in hand
      const mine = this.owned(g, c);
      const gone = mine.filter(p => g.at[p].pos < this.partitions[p].start);
      said.push(...this.resetTo(g, gone, 'wants records that retention removed'));
      const can = mine.filter(p => g.at[p].pos < this.partitions[p].end);
      if (!can.length) continue;
      const p = can.find(x => x > c.turn) ?? can[0], a = g.at[p], r = this.partitions[p].records.find(x => x.o === a.pos);
      c.turn = p;
      c.job = { p, r, left: this.time(c) };
      a.pos++;
      took.push(`${c.name} reads P${p} offset ${r.o} (${label(r)})`);
      this.fly(`p${p}`, c.name, label(r), 'ask', FLY);
    }
    if (took.length) said.push(`${and(took)}. ${took.length === 1 ? 'The record stays' : 'The records stay'} in the log.`);
    return said;
  }

  finish(g, c) {
    const { p, r } = c.job, a = g.at[p], id = `${p}:${r.o}`;
    c.job = null;
    c.count++;
    a.done = r.o + 1;
    const again = g.seen.has(id);
    if (again) g.twice++;
    g.seen.add(id);
    g.skipped.delete(id);
    const said = [`${c.name} finishes P${p} offset ${r.o} (${label(r)}).${again ? ' This record was processed before, so the work has now happened twice.' : ''}`];
    // Order holds inside a partition. Across partitions, a later record of a key can overtake.
    const early = r.key && !again && this.partitions.flatMap((part, q) => (q === p ? [] : part.records.filter(x => x.key === r.key && x.n < r.n && !g.seen.has(`${q}:${x.o}`)
      && (x.o >= g.at[q].pos || g.consumers.some(k => k.job?.p === q && k.job.r === x))).map(x => ({ x, q }))))[0];
    if (early) said.push(`But ${label(early.x)} still waits in P${early.q}: ${g.name} handles key "${r.key}" out of order.`);
    if (this.commit === 'each' || (c.due !== null && c.due <= EPS)) {
      const saved = this.save(g, c, this.commit === 'each' ? [p] : this.owned(g, c));
      if (saved.length) said.push(`It commits ${and(saved)}, the next offset to read.`);
    }
    said.push(...this.settle());
    this.tell(said, again || early ? 'bad' : 'ok');
  }

  // ---- consumers ----
  crash(g, c) {
    if (!c.up) return;
    const held = c.job && `P${c.job.p} offset ${c.job.r.o}`;
    c.up = false;
    c.job = null;
    c.due = null;
    // In a rebalance that is under way, the group goes on without it.
    c.detect = g.rebalancing ? null : DETECT;
    const mine = this.owned(g, c).map(p => `P${p}`);
    const next = g.rebalancing ? 'Here the rebalance under way goes on without it at once.'
      : mine.length ? `${and(mine)} ${mine.length === 1 ? 'stays' : 'stay'} assigned to it until the group notices, ${DETECT} s from now here (45 s by default).`
        : `It had no partition. The group notices ${DETECT} s from now here (45 s by default).`;
    this.tell([`${c.name} crashes${held ? ` in the middle of ${held}` : ''}. It sends no commit.`, next, ...this.settle()], 'bad');
  }

  /** A clean stop: it finishes its record, commits and leaves. */
  leave(g, c, how) {
    if (!c.up) {
      if (how !== 'remove') return [];
      g.consumers = g.consumers.filter(x => x !== c);
      return [`${c.name} is removed.`, ...this.rebalance(g)];
    }
    c.leaving = how;
    return [`${c.name} ${how === 'remove' ? 'is shut down' : 'stops'} cleanly.`, ...this.rebalance(g)];
  }

  join(g, c, what) {
    c.up = true;
    c.detect = null;
    c.leaving = null;
    return [`${c.name} ${what} and joins ${g.name}.`, ...this.rebalance(g)];
  }

  /** Crash or restart a Billing consumer. */
  toggle(i) {
    const g = this.groups[0], c = g.consumers[i];
    if (!c) return;
    if (c.up) { this.crash(g, c); return; }
    this.tell([...this.join(g, c, 'starts again with empty memory'), ...this.settle()]);
  }

  setSlow(i) {
    const c = this.groups[0].consumers[i];
    if (!c) return;
    c.slow = !c.slow;
    this.say(`From the next record it reads, ${c.name} needs ${this.time(c)} s for each.`, '');
  }

  setConsumers(n) {
    n = Math.max(1, Math.min(MOST, n));
    const g = this.groups[0], said = [];
    const count = () => g.consumers.filter(c => c.leaving !== 'remove').length;
    while (count() < n) {
      const back = g.consumers.find(c => c.leaving === 'remove');
      const c = back ?? this.create(g, g.consumers.length);
      if (!back) g.consumers.push(c);
      said.push(...this.join(g, c, 'starts'));
    }
    while (count() > n) {
      const c = g.consumers.filter(x => x.leaving !== 'remove').at(-1);
      said.push(...this.leave(g, c, 'remove'));
    }
    this.tell([...said, ...this.settle()]);
  }

  /** The second group: starts it, stops its one consumer, or starts that again. */
  toggleSecond() {
    let g = this.groups[1];
    if (!g) {
      g = this.group('Analytics', 'A', null);
      g.consumers.push(this.create(g, 0));
      this.tell(['A new group, Analytics, subscribes. It has its own offsets and takes nothing away from Billing.', ...this.rebalance(g), ...this.settle()]);
      return;
    }
    const c = g.consumers[0];
    const stop = c.up && !c.leaving;
    this.tell([...(stop ? this.leave(g, c, 'stop') : this.join(g, c, 'starts again')), ...this.settle()]);
  }

  /** Moves the offsets of a group back to the oldest record still in the log. */
  rewind(n) {
    const g = this.groups[n];
    if (!g) return;
    const dropped = g.consumers.filter(c => c.job);
    for (const c of dropped) c.job = null;
    g.at.forEach((a, p) => { a.pos = a.done = a.committed = this.partitions[p].start; });
    for (const c of g.consumers) c.due = null;
    this.tell([`The offsets of ${g.name} move back to the oldest record: ${and(this.partitions.map((part, p) => `P${p} to ${part.start}`))}.`,
      'Records still in the log are read again. Other groups are not affected.',
      dropped.length ? `${and(dropped.map(c => c.name))} ${dropped.length === 1 ? 'drops its' : 'drop their'} record in hand and will read it again.` : '',
      'With real Kafka you stop the consumers first, then reset the offsets.', ...this.settle()].filter(Boolean));
  }

  // ---- time ----
  /** Seconds until the next thing happens. */
  gap() {
    let next = this.stream ? this.until : Infinity;
    for (const g of this.groups) for (const c of g.consumers) {
      if (c.job) next = Math.min(next, c.job.left);
      if (c.detect !== null) next = Math.min(next, c.detect);
      if (c.due !== null && (c.due > EPS || (!c.job && !g.rebalancing))) next = Math.min(next, c.due);
    }
    if (this.retention) for (const p of this.partitions) if (p.records.length) next = Math.min(next, p.records[0].at + this.retention - this.now);
    return Math.max(0, next);
  }

  /** Moves on by dt seconds at most, and stops at the first thing that happens. */
  tick(dt) {
    const step = Math.min(dt, this.gap());
    this.now += step;
    for (const c of this.consumers) {
      if (c.job) c.job.left -= step;
      if (c.detect !== null) c.detect -= step;
      if (c.due !== null) c.due -= step;
    }
    if (this.stream) this.until -= step;
    for (const f of this.flights) f.age += dt;
    this.flights = this.flights.filter(f => f.age < FLY);

    for (const g of this.groups) {
      for (const c of g.consumers) {
        if (c.job && c.job.left <= EPS) { this.finish(g, c); return true; }
      }
    }
    for (const g of this.groups) {
      for (const c of g.consumers) {
        if (c.detect !== null && c.detect <= EPS) {
          c.detect = null;
          this.tell([`No heartbeat from ${c.name}: the group removes it.`, ...this.rebalance(g), ...this.settle()], 'bad');
          return true;
        }
        // A consumer that is working commits when it finishes, not in the middle.
        if (c.due !== null && c.due <= EPS && !c.job && !g.rebalancing) {
          const saved = this.save(g, c);
          if (!saved.length) continue;
          this.tell([`${c.name} commits ${and(saved)}: the next offset to read in each.`, ...this.settle()], 'ok');
          return true;
        }
      }
    }
    const gone = this.expire();
    if (gone.length) { this.tell([...gone, ...this.settle()], 'bad'); return true; }
    if (this.stream && this.until <= EPS) {
      this.until = 1 / RATE;
      const said = [this.publish(1), ...this.settle()];
      if (this.unfinished(this.groups[0]) >= FULL || this.sent >= 200) {
        this.stream = false;
        said.push('The simulation stops the stream here to stay small.');
      }
      this.tell(said);
      return true;
    }
    return false;
  }

  /** Runs for a length of time. For tests. */
  run(seconds) {
    for (let left = seconds; left > EPS;) {
      const step = Math.min(left, this.gap());
      this.tick(step);
      left -= step;
    }
  }
}

export const VIEWS = {
  keys: { label: 'Keys', settings: { consumers: 3, keys: 'spread' }, intro: 'Press Send 6 and see which partition each key goes to. Records stay in the log after they are read. Then choose One hot key and press Start stream.' },
  group: { label: 'Group', settings: { consumers: 2, keys: 'spread', commit: 'auto' }, intro: 'Press Send 6, then Send 6 again, and follow the committed offsets. Then crash a consumer, or change how many there are. Times are examples.' },
  replay: { label: 'Replay', settings: { consumers: 3, keys: 'spread', reset: 'latest', retention: 0 }, intro: 'Press Send 6, then Start Analytics, a second group. With latest, the default, it skips what is already there. Press Read again on its card. Then Reset, choose earliest and compare.' },
};

class KafkaPartitionsViz extends Viz {
  heading = 'A topic, its partitions and consumer groups';
  view = 'keys';
  settings = Object.fromEntries(Object.entries(VIEWS).map(([id, v]) => [id, { ...v.settings }]));
  intro = VIEWS.keys.intro;

  controls() {
    const wrap = el => { el.lastChild.style.flexWrap = 'wrap'; return el; };
    const live = (key, value, run) => { this.settings[this.view][key] = value; this.act(run); };
    const s = view => this.settings[view];
    this.sets = {
      keys: [wrap(this.choice('Keys', [['spread', 'Six keys'], ['hot', 'One hot key'], ['none', 'No key']], s('keys').keys, v => live('keys', v, () => this.sim.setKeys(v))))],
      group: [
        this.choice('Consumers', [1, 2, 3, 4].map(n => [n, String(n)]), s('group').consumers, v => live('consumers', v, () => this.sim.setConsumers(v))),
        wrap(this.choice('Commit', [['auto', `Every ${COMMIT_EVERY} s`], ['each', 'After each record']], s('group').commit, v => {
          s('group').commit = v;
          this.reset();
          this.log(v === 'auto' ? `Started again. Consumers commit every ${COMMIT_EVERY} s, the default (enable.auto.commit).`
            : 'Started again. Each consumer now commits right after it finishes a record. A crash between the work and the commit would still repeat that record. This simulation does not crash at that exact point.');
        })),
      ],
      replay: [
        wrap(this.choice('auto.offset.reset', [['latest', 'latest (default)'], ['earliest', 'earliest']], s('replay').reset, v => live('reset', v, () => this.sim.setReset(v)))),
        wrap(this.choice('Retention', [[0, '7 days (default)'], [KEEP, `${KEEP} s`]], s('replay').retention, v => live('retention', v, () => this.sim.setRetention(v)))),
      ],
    };
    const view = wrap(this.choice('Look at', Object.entries(VIEWS).map(([id, v]) => [id, v.label]), this.view, v => { this.view = v; this.intro = VIEWS[v].intro; this.reset(); }));
    view.style.flexBasis = '100%';
    return [view, ...Object.values(this.sets).flat()];
  }

  nodes() {
    const button = (run, text = '') => h('button', { type: 'button', class: 'viz-btn', style: 'white-space: normal', onclick: () => this.act(run) }, text);
    const card = (lines, buttons = [], extra = null) => {
      const name = h('p', { class: 'viz-name' }), big = h('strong', {}), rows = Array.from({ length: lines }, () => h('span', { class: 'viz-label' }));
      return { name, big, rows, box: h('div', { class: 'viz-node' }, name, big, extra, rows, buttons.length > 0 && h('div', { class: 'viz-buttons', style: 'flex-direction: column' }, buttons)) };
    };
    const stream = button(() => {
      if (this.sim.stream && this.mode === 'play') this.setMode('finish'); // or Play would start it again
      this.sim.setStream(!this.sim.stream);
    });
    const more = button(() => this.sim.addPartition(), 'Add a partition');
    const second = button(() => this.sim.toggleSecond());
    const again = [0, 1].map(n => button(() => this.sim.rewind(n), 'Read again'));
    this.el = {
      stream, more, second, again,
      producer: card(1, [button(() => this.sim.send(1), 'Send 1'), button(() => this.sim.send(6), 'Send 6'), stream, more]),
      partitions: range(0, MOST).map(() => {
        const cells = h('div', { style: 'display: flex; gap: .2rem; margin-top: .35rem; min-height: 2.6rem', role: 'img' });
        return { ...card(3, [], cells), cells, drawn: '' };
      }),
      consumers: range(0, MOST).map(i => {
        const power = button(() => this.sim.toggle(i)), slow = button(() => this.sim.setSlow(i));
        return { ...card(2, [power, slow]), power, slow };
      }),
      groups: [card(2, [again[0]]), card(3, [second, again[1]])],
      legend: h('p', { class: 'viz-label', style: 'margin: 0' }, 'A box is a record: its offset, then its key and that key\'s count. Solid green: committed by Billing. Dashed green: processed, not committed. Amber: in work.'),
    };
    const column = (children, style) => h('div', { class: 'viz-column', style }, children);
    this.el.side = column([...this.el.consumers, ...this.el.groups].map(c => c.box), 'grid-auto-flow: row; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); gap: .75rem');
    this.el.middle = column([...this.el.partitions.map(c => c.box), this.el.legend], 'grid-auto-flow: row; grid-template-columns: minmax(0, 1fr); gap: .6rem');
    this.el.left = column([this.el.producer.box]);
    return [this.el.left, this.el.middle, this.el.side];
  }

  init() { this.sim = new KafkaPartitions(this.settings[this.view], (text, kind) => this.log(text, kind)); }
  tick(dt) { return this.sim.tick(dt); }
  get busy() { return this.sim.busy; }
  next() {
    if (this.sim.unfinished(this.sim.groups[0]) >= FULL || this.sim.sent >= 200) return false;
    if (this.mode === 'play') this.sim.setStream(true);
    else this.sim.send(1);
    return true;
  }

  render() {
    const { sim, el, view } = this;
    const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    for (const [id, list] of Object.entries(this.sets)) for (const s of list) s.hidden = id !== view;
    const wide = this.stage.clientWidth > 620;
    this.stage.style.gridTemplateColumns = wide ? '7.5rem 18rem 9rem' : 'minmax(0, 1fr)';
    // Wires start at the producer's column, which is as tall as the partitions: they always leave from the side.
    el.left.style.alignSelf = wide ? 'stretch' : '';
    el.left.style.alignContent = 'center';
    this.stage.style.rowGap = wide ? '' : '2.75rem';
    const [billing, analytics] = sim.groups;

    set(el.producer.name, 'Producer');
    set(el.producer.big, `${sim.sent} sent`);
    set(el.producer.rows[0], sim.stream ? `Streaming ${RATE} a second` : '');
    set(el.stream, sim.stream ? 'Stop stream' : 'Start stream');
    el.more.hidden = view !== 'keys';
    el.more.setAttribute('aria-disabled', sim.partitions.length >= MOST);

    el.partitions.forEach((node, p) => {
      const part = sim.partitions[p];
      node.box.hidden = !part;
      if (!part) return;
      const a = billing.at[p], lag = sim.lag(billing, p), owner = a.owner;
      set(node.name, `Partition P${p}, ${owner ? `read by ${owner.name}${owner.up ? '' : ' (crashed)'}` : 'no reader'}`);
      set(node.big, lag === null ? 'No commit yet' : `Lag ${lag}`);
      this.drawCells(node, part, billing, p);
      const older = Math.max(0, node.first - part.start), newer = Math.max(0, part.end - node.first - SHOWN);
      const expires = sim.retention && part.records.length ? `. Next removal in ${seconds(part.records[0].at + sim.retention - sim.now)} s` : '';
      set(node.rows[0], `End ${part.end}${older ? `, ${older} older not shown` : ''}${newer ? `, ${newer} newer not shown` : ''}${part.start ? `. Removed below ${part.start}` : ''}${expires}`);
      const next = owner?.up ? `, next to read ${a.pos}` : '';
      set(node.rows[1], `Billing: committed ${a.committed ?? 'none'}${next}`);
      const b = analytics?.at[p], behind = b && sim.lag(analytics, p);
      set(node.rows[2], b && view === 'replay' ? `Analytics: committed ${b.committed ?? 'none'}${b.owner ? `, next to read ${b.pos}` : ''}${behind === null ? '' : `, lag ${behind}`}` : '');
      node.box.dataset.state = billing.consumers.some(c => c.job?.p === p) ? 'here' : owner && !owner.up ? 'bad' : '';
    });

    el.consumers.forEach((node, i) => {
      const c = billing.consumers[i];
      node.box.hidden = !c;
      if (!c) return;
      set(node.name, c.name);
      set(node.big, !c.up ? 'Crashed' : c.job ? `P${c.job.p} at ${c.job.r.o}` : billing.rebalancing ? 'Waiting' : 'Idle');
      const mine = sim.owned(billing, c).map(p => `P${p}`);
      set(node.rows[0], mine.length ? `Has ${mine.join(', ')}` : 'No partition');
      const soon = !c.up ? (c.detect !== null ? `, noticed in ${seconds(c.detect)} s` : '')
        : c.due !== null && view === 'group' ? `, commits in ${seconds(c.due)} s` : '';
      set(node.rows[1], `${c.count} done${c.slow ? ', slow' : ''}${c.leaving ? ', leaving' : ''}${soon}`);
      node.box.dataset.state = !c.up ? 'bad' : c.job ? 'here' : mine.length ? '' : 'off';
      node.power.hidden = node.slow.hidden = view !== 'group';
      const tag = (b, text) => { set(b, text); b.setAttribute('aria-label', `${text}, ${c.name}`); };
      tag(node.power, c.up ? 'Crash' : 'Restart');
      tag(node.slow, c.slow ? 'Make fast' : 'Make slow');
    });

    el.groups.forEach((node, n) => {
      const g = sim.groups[n];
      node.box.hidden = view === 'keys' || (n === 1 && view !== 'replay');
      set(node.name, `${n ? 'Analytics' : 'Billing'} group`);
      const known = g ? sim.partitions.map((_, p) => sim.lag(g, p)).filter(x => x !== null) : [];
      set(node.big, !g ? 'Not started' : known.length ? `Lag ${known.reduce((x, y) => x + y, 0)}` : 'No commit');
      set(node.rows[0], g ? `${g.twice} processed twice` : '');
      set(node.rows[1], g?.rebalancing ? 'Rebalancing' : '');
      if (n === 1) {
        const c = g?.consumers[0];
        set(node.rows[2], !c ? '' : !c.up ? 'A1 stopped' : c.job ? `A1 works on P${c.job.p} at ${c.job.r.o}` : 'A1 idle');
        set(el.second, !c ? 'Start Analytics' : c.up && !c.leaving ? 'Stop A1' : 'Start A1');
      }
      el.again[n].hidden = view !== 'replay';
      el.again[n].setAttribute('aria-disabled', !g);
      el.again[n].setAttribute('aria-label', `Read again, ${n ? 'Analytics' : 'Billing'}`);
    });

    for (const node of [el.producer, ...el.partitions, ...el.consumers, ...el.groups]) for (const row of node.rows) row.hidden = !row.textContent;

    const at = id => {
      if (id === 'producer') return wide ? el.left : el.producer.box;
      if (id[0] === 'p') return el.partitions[Number(id.slice(1))].box;
      if (id[0] === 'A') return el.groups[1].box;
      return billing.consumers[Number(id.slice(1)) - 1] && el.consumers[Number(id.slice(1)) - 1].box;
    };
    // Stacked, as on a phone, wires would cross the cards, so one wire joins each pair of rows.
    const wires = wide ? [
      ...sim.partitions.map((_, p) => ({ a: el.left, b: el.partitions[p].box })),
      ...sim.partitions.flatMap((_, p) => {
        const c = billing.at[p].owner;
        return c && billing.consumers.includes(c) ? [{ a: el.partitions[p].box, b: el.consumers[c.i].box, off: !c.up }] : [];
      }),
    ] : [{ a: el.producer.box, b: el.middle }, { a: el.middle, b: el.side }];
    const end = id => (wide || id === 'producer' ? at(id) : id[0] === 'p' ? el.middle : el.side);
    this.draw(wires, sim.flights.filter(f => f.age >= 0 && at(f.from) && at(f.to) && (view === 'replay' || (f.from[0] !== 'A' && f.to[0] !== 'A')))
      .map(f => ({ a: end(f.from), b: end(f.to), t: f.age / FLY, text: f.text, kind: f.kind })));
  }

  /** The records of a partition around the committed offset of Billing. */
  drawCells(node, part, g, p) {
    const a = g.at[p], work = g.consumers.find(c => c.job?.p === p)?.job.r.o;
    node.first = Math.max(part.start, Math.min(a.committed ?? a.pos, part.end - SHOWN));
    const list = part.records.filter(r => r.o >= node.first && r.o < node.first + SHOWN).map(r => {
      const state = r.o === work ? 'work' : a.committed !== null && r.o < a.committed ? 'committed' : r.o < a.done && g.seen.has(`${p}:${r.o}`) ? 'done' : 'new';
      return { o: r.o, text: label(r).replace(' ', ''), state };
    });
    const key = JSON.stringify(list);
    if (key === node.drawn) return;
    node.drawn = key;
    const looks = {
      new: 'border: 1px solid var(--edge)', work: 'border: 2px solid var(--here); background: var(--tint)',
      committed: 'border: 2px solid var(--ok)', done: 'border: 2px dashed var(--ok)',
    };
    const words = { new: 'not finished', work: 'in work', committed: 'committed', done: 'processed, not committed' };
    node.cells.setAttribute('aria-label', list.length ? `Records: ${list.map(r => `offset ${r.o}, ${r.text}, ${words[r.state]}`).join('; ')}` : 'No records');
    node.cells.replaceChildren(...(list.length ? list.map(r => h('span', {
      style: `flex: 0 1 2.6rem; min-width: 0; overflow: hidden; text-align: center; border-radius: 4px; font: .75rem/1.3 var(--mono); color: var(--strong); padding: .1rem 0; ${looks[r.state]}`,
    }, h('span', { style: 'display: block; color: var(--muted)' }, String(r.o)), r.text))
      : [h('span', { class: 'viz-label' }, part.end ? 'All records removed' : 'Empty')]));
  }
}
define('kafka-partitions', KafkaPartitionsViz);
