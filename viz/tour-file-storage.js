// The finished design of chapter 11.5. One shared folder with one report of three blocks, on a laptop and a phone. Times are those of the chapter, not to scale.
import { define } from './base.js';
import { Tour, World } from './tour.js';

const REPORT = 'report.txt', FIRST = ['a', 'b', 'c'];
const KEEP = 30, YOUNG = 1;   // days: how long old versions stay, and how old an unused block must be
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const same = (a, b) => !!a && !!b && a.path === b.path && a.blocks.join() === b.blocks.join();
/** Does this file on a device differ from what the server last confirmed? */
const changed = f => f.gone || !same(f, f.synced);
const short = f => f.path === REPORT ? 'the report' : 'the conflicted copy';
const cap = s => s[0].toUpperCase() + s.slice(1);

/** The design with no drawing. A version is numbered by its place in the journal, so no number is ever used twice. */
export class FileSync extends World {
  parts = { laptop: 'The laptop', phone: 'The phone', api: 'The API servers', db: 'PostgreSQL', redis: 'Redis', notifiers: 'The notifiers', objects: 'Object storage', worker: 'The worker' };
  breaks = '';          // where the laptop loses its connection: '', 'ask', 'upload', 'confirm' or 'commit'
  now = 0;              // days
  // PostgreSQL
  seq = 1;
  floor = 0;            // the journal starts after this number
  files = new Map([['f1', { id: 'f1', path: REPORT, blocks: FIRST, version: 1, gone: false, at: 0 }]]);
  journal = [{ seq: 1, change: 0, op: 'put', file: 'f1', path: REPORT, blocks: FIRST, at: 0 }];
  versions = [{ file: 'f1', seq: 1, blocks: FIRST, until: null }];
  rows = FIRST.map(hash => ({ hash, key: `${hash}/1`, state: 'ready', since: 0 }));
  // object storage: key -> the bytes, here only their hash
  objects = new Map(this.rows.map(r => [r.key, r.hash]));
  // the devices: local files, the cursor, and a commit whose answer never came
  dev = Object.fromEntries(['laptop', 'phone'].map(id => [id, {
    id, cursor: 1, sent: null, behind: false,
    files: new Map([['f1', { id: 'f1', path: REPORT, blocks: FIRST, base: 1, synced: { path: REPORT, blocks: FIRST }, gone: false }]]),
  }]));
  told = new Set();     // devices that have just received a notice
  made = 1;             // counts ids, edits and key suffixes

  // ---- stopping and starting ----
  toggle(id) {
    const [text, kind] = super.toggle(id);
    if (id in this.dev) return [kind === 'bad' ? `The ${id} is offline. Sam can go on working on it.` : `The ${id} is online again.`, kind];
    return [`${text} ${kind === 'bad' ? this.stopped(id) : this.started(id)}`.trim(), kind];
  }

  stopped(id) {
    return {
      api: 'All of them, in three zones, which should never happen. Devices go on working on their own files.',
      db: 'Nothing can be committed or listed. Devices go on working on their own files.',
      redis: 'From now on notices are lost. A change arrives with the next question of a device, up to 10 minutes later.',
      notifiers: 'No device is connected now, so no notice arrives. A change arrives with the next question, up to 10 minutes later.',
      objects: 'New contents can be neither sent nor fetched. Deletes still work.',
      worker: 'Nobody notices. Only the bill grows.',
    }[id];
  }

  started(id) {
    const marked = this.rows.filter(r => r.state === 'deleting').length;
    if (id === 'redis') return 'It stores nothing, so a notice that was lost stays lost.';
    if (id === 'notifiers') return this.online.length ? 'Devices that are online connect again, and ask with their cursor.' : 'No device is online to connect.';
    if (id === 'db') return 'Every committed row is there.';
    if (id === 'objects') return 'Every object is there.';
    return id === 'worker' && marked ? `${cap(count(marked, 'row'))} still marked "deleting" will be finished first.` : '';
  }

  /** The story that follows by itself when this part was started: a device asks whenever it connects. */
  after(id) {
    if (!this.up(id)) return null;
    if (id in this.dev) return `${id}Back`;
    return id === 'notifiers' && this.online.length ? 'reconnect' : null;
  }

  get online() { return Object.keys(this.dev).filter(id => this.up(id)); }

  *laptopBack() { yield* this.back('laptop'); }
  *phoneBack() { yield* this.back('phone'); }
  *back(id) {
    if (!this.up(id)) {
      yield { at: id, kind: 'ok', say: `The ${id} is online again.` };
      this.down.delete(id);
    }
    yield* this.sync(id, true);
    yield* this.drain();
  }
  *reconnect() { yield* this.all(this.online); }
  *apart() {
    yield { at: 'laptop', say: 'Both devices go offline. Sam can go on working on each.' };
    this.down.add('laptop').add('phone');
  }

  // ---- what Sam does ----
  *laptopEdit() { yield* this.edit('laptop'); }
  *phoneEdit() { yield* this.edit('phone'); }
  *firstText() { yield* this.edit('laptop', FIRST); }

  report(id) { return [...this.dev[id].files.values()].find(f => f.path === REPORT && !f.gone); }
  offline(id) { return this.up(id) ? '' : ` The ${id} is offline, so for now this is only on its own disk.`; }

  *edit(id, blocks) {
    const f = this.report(id);
    if (f && blocks && f.blocks.join() === blocks.join()) { yield { at: id, say: `The report on the ${id} has the first text already.` }; return; }
    const what = blocks ? (f ? `Sam puts the first text of the report back on the ${id}.` : `There is no report on the ${id}. Sam makes a new one with the first text.`)
      : f ? `Sam changes the report on the ${id}. One of its three blocks is different now.` : `There is no report on the ${id}. Sam makes a new one, with three blocks.`;
    yield { at: id, say: what + this.offline(id) };
    const next = blocks ?? ['a', `b${++this.made}`, 'c'];
    if (f) f.blocks = next;
    else this.add(this.dev[id], REPORT, next);
    yield* this.go(id);
  }

  *remove() {
    const f = this.report('phone');
    if (!f) { yield { at: 'phone', say: 'There is no report on the phone, so there is nothing to delete.' }; return; }
    yield { at: 'phone', say: `Sam deletes the report on the phone.${this.offline('phone')}` };
    if (f.base) f.gone = true;
    else this.dev.phone.files.delete(f.id);
    yield* this.go('phone');
  }

  add(d, path, blocks) {
    const id = `f${++this.made}`;
    d.files.set(id, { id, path, blocks, base: 0, synced: null, gone: false });
  }

  *go(id) {
    if (!this.up(id)) return;
    yield* this.sync(id, false);
    yield* this.drain();
  }

  // ---- time ----
  *minutes() {
    this.now += 10 / 1440;
    yield { at: this.online[0] ?? 'laptop', say: `Ten minutes pass. ${this.online.length ? 'A device that is online now asks with its cursor, whether it had a notice or not.' : 'Both devices are offline, so nobody asks.'}` };
    yield* this.all(this.online);
  }

  *month() {
    // During these days the devices ask all the time. Only questions that change something are shown.
    yield* this.all(this.online.filter(id => { const d = this.dev[id]; return d.sent || d.cursor < this.seq || [...d.files.values()].some(changed); }));
    this.now += 31;
    const old = this.versions.filter(v => this.expired(v.until)).length;
    yield { at: 'db', say: `31 days pass. ${old ? `${count(old, 'old version')} may be destroyed now, when the worker comes.` : 'No old version is waiting to be destroyed.'}` };
  }

  *all(ids) {
    for (const id of ids) yield* this.sync(id, true);
    yield* this.drain();
  }

  // ---- one device and the server ----
  *drain() {
    while (this.told.size) yield* this.sync([...this.told][0], true);
  }

  /** Sends what is new here, then asks for what is new there. After a conflict there is something to send again. */
  *sync(id, ask) {
    const d = this.dev[id];
    this.told.delete(id);
    for (;;) {
      if (!(yield* this.push(d))) return;
      if (!ask && !d.behind) return;
      ask = false;
      if (!(yield* this.pull(d)) || ![...d.files.values()].some(changed)) return;
    }
  }

  /** A request as far as the database. Returns true if both answer. */
  *call(d, text, say) {
    if (!this.up('api')) {
      yield { from: d.id, to: 'api', text, kind: 'bad', say: `No answer from the API servers. The ${d.id} keeps its files as they are and tries again later.` };
      return false;
    }
    yield { from: d.id, to: 'api', text, say };
    if (this.up('db')) return true;
    yield { from: 'api', to: 'db', text: 'query', kind: 'bad', say: 'The database does not answer.' };
    yield { from: 'api', to: d.id, text: '503', kind: 'bad', say: `503. The ${d.id} keeps its files as they are and tries again later.` };
    return false;
  }

  /** Returns false when the connection or the server is lost, so that going on makes no sense. */
  *push(d) {
    if (d.sent) {
      const v = yield* this.commit(d, d.sent, true);
      if (!v) return false;
      this.settle(d, d.sent, v);
    }
    for (const f of [...d.files.values()].filter(changed).sort((a, b) => b.gone - a.gone)) {
      if (!f.gone) {
        const end = yield* this.upload(d, f);
        if (end === 'stop') return false;
        if (end === 'wait') continue;
      }
      const change = { id: ++this.made, op: f.gone ? 'delete' : 'put', file: f.id, path: f.path, blocks: f.blocks, base: f.base };
      const v = yield* this.commit(d, change, false);
      if (!v) return false;
      this.settle(d, change, v);
    }
    return true;
  }

  lose(d, where) { return d.id === 'laptop' && this.breaks === where; }
  row(hash) { return this.rows.find(r => r.hash === hash && r.state !== 'deleting'); }

  *upload(d, f) {
    if (!(yield* this.call(d, `${f.blocks.length} hashes`, `The ${d.id} cuts ${short(f)} into blocks and asks which ones the folder is missing. Only hashes travel, no bytes.`))) return 'stop';
    const missing = f.blocks.filter(h => this.row(h)?.state !== 'ready'), n = missing.length;
    const dying = missing.some(h => !this.row(h) && this.rows.some(r => r.hash === h));
    yield { from: 'api', to: 'db', text: 'ready?', say: !n ? 'The folder has every one of these blocks, and all are "ready".'
      : `${n} of ${f.blocks.length} ${n === 1 ? 'is' : 'are'} not "ready".${dying ? ' A block marked "deleting" counts as missing: it gets a new row and a new key, so the late delete of the old key cannot hit it.' : n === 1 ? ' It has a row in state "pending" now.' : ' Each has a row in state "pending" now.'}` };
    for (const hash of missing) {
      const r = this.row(hash);
      if (r) r.since = this.now;
      else this.rows.push({ hash, key: `${hash}/${++this.made}`, state: 'pending', since: this.now });
    }
    const text = `${n} missing`;
    if (this.lose(d, 'ask')) {
      yield { from: 'api', to: d.id, text, kind: 'bad', say: 'The connection breaks after the question. No version has changed, and asking again costs almost nothing.' };
      return 'stop';
    }
    yield { from: 'api', to: d.id, text, kind: 'ok', say: n ? `${count(n, 'block')} missing, each with a presigned URL to send it to.` : 'Nothing is missing, so no bytes have to travel.' };
    if (!n) return this.lose(d, 'confirm') ? yield* this.cut(d) : 'ok';
    const size = `${n * 4} MB`;
    if (!this.up('objects')) {
      yield { from: d.id, to: 'objects', text: size, kind: 'bad', say: `Object storage does not answer. ${cap(short(f))} waits on the ${d.id}, and nothing has changed for the other device.` };
      return 'wait';
    }
    yield { from: d.id, to: 'objects', text: size, say: `Only ${n === 1 ? 'the missing block travels' : `the ${n} missing blocks travel`}, straight to object storage. The API servers never carry these bytes.` };
    const rows = missing.map(h => this.row(h));
    rows.forEach(r => this.objects.set(r.key, r.hash));
    if (this.lose(d, 'upload')) {
      yield { at: d.id, kind: 'bad', say: 'The connection breaks after the upload. The bytes are stored, but no version names them, so nobody sees half a file.' };
      return 'stop';
    }
    if (!(yield* this.call(d, 'confirm', `The ${d.id} says that the upload is done.`))) return 'stop';
    yield { from: 'api', to: 'objects', text: 'check', say: `The API server does not just believe it. It checks ${n === 1 ? 'the object, and sets its row' : 'the objects, and sets their rows'} to "ready".` };
    rows.forEach(r => { r.state = 'ready'; });
    return this.lose(d, 'confirm') ? yield* this.cut(d) : 'ok';
  }

  *cut(d) {
    yield { at: d.id, kind: 'bad', say: 'The connection breaks before the commit. All blocks are "ready", but nothing is committed, so the other device sees no change.' };
    return 'stop';
  }

  /** What the transaction finds, with the folder row locked. */
  judge(c) {
    const old = this.journal.find(j => j.change === c.id), f = this.files.get(c.file);
    if (old) return { code: 200, seq: old.seq, why: 'This change_id is in the journal already. Nothing is written twice, and the first result is given again.' };
    if (c.op === 'delete' && !f) return { code: 409, why: 'This file is not there any more. Nothing is written.' };
    if (f && f.version !== c.base) return { code: 409, why: `The base version is not the current one: ${f.gone ? 'the file has been deleted' : 'another change came first'}. Nothing is written.` };
    if (c.op === 'put') {
      if ([...this.files.values()].some(o => o !== f && !o.gone && o.path === c.path)) return { code: 409, why: 'Another file has this name already. Nothing is written.' };
      if (c.blocks.some(h => this.row(h)?.state !== 'ready')) return { code: 422, why: 'Some blocks are not there any more. Nothing is written, and the device must ask for the missing ones first.' };
    }
    return { code: 201, seq: this.seq + 1, why: `One transaction: the ${c.op === 'delete' ? 'delete' : 'new version'} and number ${this.seq + 1} in the journal. Both are stored, or neither.` };
  }

  *commit(d, c, again) {
    const say = again ? `The ${d.id} never saw the answer to its last change. It sends the same change again, with the same change_id.`
      : c.op === 'delete' ? `The ${d.id} asks to delete the file, and names the version that it knows.`
        : `The ${d.id} asks to commit ${short(c)}: a list of hashes, and the version it started from.`;
    if (!(yield* this.call(d, again ? 'same change' : c.op === 'delete' ? 'delete' : 'change', say))) return null;
    const v = this.judge(c), done = v.code === 201, lost = this.lose(d, 'commit');
    yield { from: 'api', to: 'db', text: done ? 'COMMIT' : 'check', say: v.why };
    if (done) this.write(c);
    if (lost) {
      d.sent = c;
      yield { from: 'api', to: d.id, text: v.code, kind: 'bad', say: `The connection breaks, and the answer ${v.code} is lost. The ${d.id} cannot know whether its change is stored.` };
    } else {
      yield { from: 'api', to: d.id, text: v.code, kind: v.seq ? 'ok' : 'bad', say: {
        200: `200, number ${v.seq}. The ${d.id} knows now that its change is stored.`,
        201: `201, number ${v.seq}. The change is safe and visible.`,
        409: c.op === 'delete' ? '409 conflict. This delete has changed nothing in the folder.' : `409 conflict. Nothing is lost: the bytes are still on the ${d.id}.`,
        422: '422 blocks_missing.',
      }[v.code] };
    }
    if (done) yield* this.publish(d.id === 'laptop' ? 'phone' : 'laptop', v.seq);
    return lost ? null : v;
  }

  write(c) {
    const gone = c.op === 'delete', seq = ++this.seq;
    this.files.set(c.file, { id: c.file, path: c.path, blocks: gone ? [] : c.blocks, version: seq, gone, at: this.now });
    this.versions.filter(v => v.file === c.file && v.until === null).forEach(v => { v.until = this.now; });
    if (!gone) this.versions.push({ file: c.file, seq, blocks: c.blocks, until: null });
    this.journal.push({ seq, change: c.id, op: c.op, file: c.file, path: c.path, blocks: c.blocks, at: this.now });
  }

  /** The device learns how its change ended. */
  settle(d, c, v) {
    const f = d.files.get(c.file);
    d.sent = null;
    if (!v.seq) { d.behind ||= v.code === 409; return; }
    if (v.seq === d.cursor + 1) d.cursor = v.seq;
    else if (v.seq > d.cursor) d.behind = true;
    if (c.op === 'delete') d.files.delete(c.file);
    else Object.assign(f, { base: v.seq, synced: { path: c.path, blocks: c.blocks } });
  }

  // ---- the notice ----
  *publish(to, seq) {
    const text = `at ${seq}`;
    if (!this.up('redis')) { yield { from: 'api', to: 'redis', text, kind: 'bad', say: 'Redis does not answer, so the notice is lost. Nobody sends it again. The change itself is safe in the journal.' }; return; }
    yield { from: 'api', to: 'redis', text, say: `After the commit: "this folder is at number ${seq}". Not what has changed, only the number.` };
    if (!this.up('notifiers')) { yield { from: 'redis', to: 'notifiers', text, kind: 'bad', say: 'No notifier is listening. Redis stores nothing, so the notice is lost. The change itself is safe in the journal.' }; return; }
    yield { from: 'redis', to: 'notifiers', text, say: 'Redis passes it on to the notifiers and forgets it.' };
    if (!this.up(to)) { yield { at: 'notifiers', say: `The ${to} is not connected, so there is nobody to tell. It will ask when it comes back.` }; return; }
    yield { from: 'notifiers', to, text, kind: 'ok', say: `The ${to} learns that there may be something new, over the connection that it keeps open.` };
    this.told.add(to);
  }

  // ---- asking for changes ----
  /** Returns true if the files of the device changed. */
  *pull(d) {
    if (!(yield* this.call(d, `after ${d.cursor}?`, `The ${d.id} asks for all changes after number ${d.cursor}, its cursor.`))) return false;
    const full = d.cursor < this.floor;
    let list = this.journal.filter(j => j.seq > d.cursor);
    if (full) {
      yield { from: 'api', to: 'db', text: 'journal', say: `The journal keeps 30 days. The change after number ${d.cursor} is not in it any more.` };
      yield { from: 'api', to: d.id, text: '410', kind: 'bad', say: `410 cursor_too_old. The ${d.id} has been away for too long to catch up change by change.` };
      yield { from: d.id, to: 'api', text: 'all files?', say: 'So it asks for the full listing instead, and will go on from the number of that listing.' };
      list = this.listing(d);
    } else yield { from: 'api', to: 'db', text: 'journal', say: 'The journal of this folder is read from that number on.' };
    const next = this.seq, n = full ? [...this.files.values()].filter(f => !f.gone).length : list.length;
    yield { from: 'api', to: d.id, text: full ? count(n, 'file') : n ? count(n, 'change') : 'nothing new', kind: 'ok', say: full ? `The folder has ${count(n, 'file')} and is at number ${next}. The ${d.id} compares this with its own files.`
      : n ? `${count(n, 'change')}, up to number ${next}.` : `Nothing is new. The ${d.id} is at number ${next}, like the folder.` };
    if (full) this.renew(d);
    if (!list.length) { this.reach(d, next); return full; }

    // Only the last change of each file matters.
    const last = list.filter(c => !list.some(o => o.file === c.file && o.seq > c.seq)), needs = this.needs(d, last);
    if (needs.length) {
      const text = count(needs.length, 'block');
      yield { from: d.id, to: 'api', text: `${text}?`, say: `${text} of this ${needs.length === 1 ? 'is' : 'are'} not on the ${d.id}. The API server answers with a presigned URL for each.` };
      if (!this.up('objects')) {
        yield { from: d.id, to: 'objects', text, kind: 'bad', say: 'Object storage does not answer. The cursor stays in front of the first change that needs these bytes, so that change will not be forgotten.' };
        return full ? false : yield* this.prefix(d, list);
      }
      yield { from: 'objects', to: d.id, text: `${needs.length * 4} MB`, kind: 'ok', say: `${needs.length === 1 ? 'The block comes' : 'The blocks come'} straight from object storage, not through the API servers.` };
    }
    const notes = this.apply(d, last);
    this.reach(d, next);
    yield { at: d.id, kind: 'ok', say: `${notes || 'Its files are already right.'} Then the cursor moves to ${next}.` };
    return true;
  }

  reach(d, seq) {
    d.cursor = seq;
    if (seq === this.seq) d.behind = false;
  }

  /** The full listing, written as the changes that this device needs. */
  listing(d) {
    const live = [...this.files.values()].filter(f => !f.gone);
    return [
      ...[...d.files.values()].filter(f => f.base && !live.some(l => l.id === f.id)).map(f => ({ op: 'delete', file: f.id, seq: this.seq, lost: true })),
      ...live.filter(l => !(d.files.get(l.id)?.base >= l.version)).map(l => ({ op: 'put', file: l.id, path: l.path, blocks: l.blocks, seq: l.version })),
    ];
  }

  /** A file that was never confirmed gets a new id. Its old id may belong to a file that has come and gone since. */
  renew(d) {
    for (const f of [...d.files.values()]) if (!f.base && !(this.files.get(f.id)?.gone === false)) {
      d.files.delete(f.id);
      this.add(d, f.path, f.blocks);
    }
  }

  /** The blocks that these changes need and no file on the device has. */
  needs(d, changes) {
    const here = new Set([...d.files.values()].filter(f => !f.gone).flatMap(f => f.blocks));
    const puts = changes.filter(c => c.op === 'put' && !(d.files.get(c.file)?.base >= c.seq));
    return [...new Set(puts.flatMap(c => c.blocks))].filter(h => !here.has(h));
  }

  /** Without object storage: one change after the other, as far as no bytes are needed. */
  *prefix(d, list) {
    const notes = [];
    let done = 0;
    for (const c of list) {
      if (this.needs(d, [c]).length) break;
      notes.push(this.apply(d, [c]));
      this.reach(d, c.seq);
      done++;
    }
    if (done) yield { at: d.id, say: `What needs no bytes can be done. ${notes.filter(Boolean).join(' ')} The cursor moves to ${d.cursor}.`.replace('  ', ' ') };
    return done > 0;
  }

  apply(d, changes) {
    const notes = changes.map(c => c.op === 'delete' ? this.applyDelete(d, c) : this.applyPut(d, c));
    const live = [...d.files.values()].filter(f => !f.gone);
    for (const f of live) {
      if (!changed(f) || !live.some(o => o !== f && o.path === f.path)) continue;
      const name = f.path;
      f.path = this.copyName(d);
      notes.push(`Two files want the name "${name}". The one that was not sent yet becomes "${f.path}".`);
    }
    return notes.filter(Boolean).join(' ');
  }

  applyDelete(d, c) {
    const f = d.files.get(c.file);
    if (!f || f.base >= c.seq) return '';
    if (f.gone || !changed(f)) { d.files.delete(f.id); return `"${f.path}" is removed from the ${d.id}.`; }
    d.files.delete(f.id);
    if (c.lost) this.add(d, f.path, f.blocks);
    else d.files.set(f.id, { ...f, base: c.seq, synced: null });
    return `"${f.path}" was deleted in the folder, but the ${d.id} has an edit that was not sent. The edit wins: the file comes back.`;
  }

  applyPut(d, c) {
    const f = d.files.get(c.file), remote = { path: c.path, blocks: c.blocks };
    if (f?.base >= c.seq) return '';
    let note = f ? `The new "${c.path}" is written under a temporary name, checked, and then renamed.` : `"${c.path}" is new on the ${d.id}.`;
    if (f?.gone) note = `"${c.path}" was deleted on the ${d.id}, but edited in the folder. The edit wins: the file comes back.`;
    else if (f && same(f, remote)) note = `"${c.path}" has the same contents in the folder and on the ${d.id}, so there is no conflict.`;
    else if (f && changed(f)) {
      const name = this.copyName(d);
      this.add(d, name, f.blocks);
      note = `The report has a change in the folder and another one on the ${d.id}. The first commit keeps the name. The edit made here becomes "${name}".`;
    }
    d.files.set(c.file, { id: c.file, ...remote, base: c.seq, synced: remote, gone: false });
    return note;
  }

  copyName(d) {
    const taken = new Set([...d.files.values()].map(f => f.path));
    for (let i = 1; ; i++) {
      const name = `report (conflicted copy, ${d.id}${i > 1 ? ` ${i}` : ''}).txt`;
      if (!taken.has(name)) return name;
    }
  }

  // ---- the worker ----
  expired(day) { return day !== null && this.now - day >= KEEP; }

  *clean() { yield* this.work(false); }
  *crash() { yield* this.work(true); }

  *work(dies) {
    if (!this.up('worker')) { yield { at: 'worker', kind: 'bad', say: 'The worker is stopped. Nothing is destroyed, and only the bill grows.' }; return; }
    if (!this.up('db')) { yield { from: 'worker', to: 'db', text: 'what is old?', kind: 'bad', say: 'The database does not answer. The worker destroys nothing that it cannot look up.' }; return; }
    const versions = this.versions.filter(v => !this.expired(v.until)), old = this.versions.length - versions.length;
    const used = new Set(versions.flatMap(v => v.blocks));
    const left = this.rows.filter(r => r.state === 'deleting').length;
    const marks = this.rows.filter(r => r.state !== 'deleting' && !used.has(r.hash) && this.now - r.since >= YOUNG);
    const say = [
      left && `${count(left, 'block')} still marked "deleting" from an earlier run.`,
      old && `${count(old, 'version')} replaced or deleted more than 30 days ago: removed.`,
      marks.length && `${count(marks.length, 'block')} older than a day that no version uses: marked "deleting", and committed.`,
    ].filter(Boolean).join(' ');
    yield { from: 'worker', to: 'db', text: say ? 'mark' : 'what is old?', say: say || 'No version and no block is old enough to be destroyed.' };
    this.versions = versions;
    marks.forEach(r => { r.state = 'deleting'; });
    this.journal = this.journal.filter(j => !this.expired(j.at));
    this.floor = this.journal.length ? this.journal[0].seq - 1 : this.seq;
    for (const f of this.files.values()) if (f.gone && this.expired(f.at)) this.files.delete(f.id);

    const doomed = this.rows.filter(r => r.state === 'deleting'), n = doomed.length;
    if (dies) { yield { at: 'worker', kind: 'bad', say: n ? 'The worker dies here. The objects are still there, but their rows say "deleting", so the next run will find them.' : 'The worker dies here. It had nothing left to do, so nothing is half done.' }; return; }
    if (!n) return;
    const text = `delete ${n}`;
    if (!this.up('objects')) { yield { from: 'worker', to: 'objects', text, kind: 'bad', say: 'Object storage does not answer. The rows stay "deleting", and the next run tries again.' }; return; }
    const back = doomed.some(r => this.row(r.hash));
    yield { from: 'worker', to: 'objects', text, say: `${count(n, 'object')} deleted, by key.${back ? ' The same bytes have come back since then, but under a new key. This delete does not touch them.' : ''}` };
    doomed.forEach(r => this.objects.delete(r.key));
    yield { from: 'worker', to: 'db', text: 'delete rows', say: 'The rows go last. A crash before this only means that the work is done once more.' };
    this.rows = this.rows.filter(r => !doomed.includes(r));
  }
}

class FileStorageTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow a story, hop by hop. Or edit the report yourself, take a device offline, and stop a part to see what still works.';
  World = FileSync;
  cards = [
    ['laptop', 'Sam\'s laptop', 'files, a cursor', 'Go offline'], ['api', 'API servers', '3, in 3 zones', 'Stop all'], ['db', 'PostgreSQL', 'shards, by folder', 'Stop'],
    ['objects', 'Object storage', 'the blocks', 'Stop'], ['redis', 'Redis', 'passes notices on', 'Stop'], ['worker', 'Worker', 'cleans up', 'Stop'],
    ['phone', 'Sam\'s phone', 'files, a cursor', 'Go offline'], ['notifiers', 'Notifiers', 'open connections', 'Stop all'],
  ];
  wires = [['laptop', 'api'], ['phone', 'api'], ['api', 'db'], ['laptop', 'objects'], ['phone', 'objects'], ['api', 'objects'], ['api', 'redis'], ['redis', 'notifiers'], ['notifiers', 'phone'], ['notifiers', 'laptop'], ['worker', 'db'], ['worker', 'objects']];
  actions = [['laptopEdit', 'Edit on laptop'], ['phoneEdit', 'Edit on phone'], ['remove', 'Delete on phone'], ['firstText', 'First text back, on laptop'], ['minutes', '10 minutes pass'], ['month', '31 days pass'], ['clean', 'Worker cleans up'], ['crash', 'Worker marks, then crashes']];
  script = ['laptopEdit', 'month', 'crash', 'firstText', 'clean', 'apart', 'laptopEdit', 'phoneEdit', 'laptopBack', 'phoneBack'];

  controls() {
    const at = [['', 'Never'], ['ask', 'After asking'], ['upload', 'After upload'], ['confirm', 'Before commit'], ['commit', 'After commit']];
    return [...super.controls(), this.choice('The laptop loses its connection', at, '', v => { this.breaks = v; this.setup(); })];
  }
  setup() { this.world.breaks = this.breaks ?? ''; }

  /** A device that comes back asks at once. */
  flip(id) {
    if (this.story) return;
    super.flip(id);
    const then = this.world.after(id);
    if (then) this.run(then);
  }

  holds(w) {
    const device = ({ files, cursor }) => {
      const all = [...files.values()], live = all.filter(f => !f.gone).length, wait = all.filter(changed).length;
      return `${live ? count(live, 'file') : 'No files'}, at ${cursor}${wait ? `, ${wait} to send` : ''}`;
    };
    const state = s => w.rows.filter(r => r.state === s).length, some = s => state(s) ? `, ${state(s)} ${s}` : '';
    return {
      laptop: device(w.dev.laptop), phone: device(w.dev.phone),
      api: 'Hold nothing',
      db: `At ${w.seq}: ${state('ready')} ready${some('pending')}${some('deleting')}`,
      objects: count(w.objects.size, 'block'),
      redis: 'Stores nothing',
      notifiers: `${w.online.length} connected`,
      worker: 'Waits for you',
    };
  }

  render() {
    super.render();
    const holds = this.holds(this.world);
    for (const id of ['laptop', 'phone']) if (!this.world.up(id)) {
      this.el[id].held.textContent = `Offline. ${holds[id]}`;
      this.el[id].btn.textContent = 'Go online';
    }
  }
}
define('tour-file-storage', FileStorageTour);
