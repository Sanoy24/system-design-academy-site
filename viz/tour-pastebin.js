// The finished design of chapter 11.2. The newest paste is followed through every part. Times are those of the chapter, not to scale.
import { define } from './base.js';
import { Tour, World } from './tour.js';

const CODES = ['aZ3kP9xQm81TbR7y', 'Wc4E2kfR0dUj5LhN', 'v7Ks2MqXy1Bt6GpZ', 'Jn8rTa5CwD3eHf9i'];
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** A different code for each n: the last characters are n itself. */
const codeOf = n => CODES[n] ?? `Xb4Tq9Lw2Vm${String(n).padStart(5, '0')}`.slice(0, 16).split('').map((c, i) => (i < 11 ? DIGITS[(DIGITS.indexOf(c) + n * (i + 3)) % 62] : c)).join('');
const SERVERS = 3;

/**
 * The design with no drawing. A paste is { code, large, row, object, told }:
 *   row     null (no row), 'pending', 'late' (pending for over an hour), 'ready' or 'ended'
 *   object  whether its text is in the object store
 *   told    whether its author received the link
 */
export class Pastebin extends World {
  parts = { cdn: 'The CDN', lb: 'The load balancer', store: 'The object store', app: 'App server', standby: 'The standby', worker: 'The worker', db: 'The database', backup: 'Backups' };
  large = false;      // the size of the next new paste
  dies = 0;           // the app server dies after this write of a new paste
  pastes = [];        // those with a row, and the newest one
  p = null;           // the newest paste
  failed = null;      // a new paste that left no row, so its author can only try again
  made = 0;
  edge = false;       // the CDN has a copy of the newest paste
  behind = false;     // the standby has missed a change
  kept = new Set();   // codes whose rows are in the backups
  servers = SERVERS;
  last = '';          // the last answer that the browser saw

  toggle(id) {
    if (id === 'app') return this.crash();
    const [text, kind] = super.toggle(id);
    const more = {
      cdn: ['Every request enters here, so nothing gets in until DNS sends people straight to the balancer.', ''],
      lb: ['Only pastes of which the CDN has a fresh copy can still be read.', ''],
      store: ['Small texts are in the database and still work. Large ones cannot be saved or read.', 'It lost nothing.'],
      standby: [this.up('db') ? 'The database goes on alone, and an alarm rings.' : 'Now nobody can take over from the database.', !this.behind ? 'It missed nothing.' : this.up('db') ? 'It copies the changes it missed.' : 'It lacks the last changes, so it must not take over. The database has to come back.'],
      worker: ['Readers notice nothing, because every query refuses what has ended. But nothing is destroyed any more.', 'Its next run takes all that has waited.'],
      db: [this.up('standby') && !this.behind ? 'The standby needs a minute or two to take over. Until then nothing can be saved, and only fresh copies in the CDN can be read.' : 'The standby is stopped too, so nobody can take over.', !this.up('standby') ? 'It runs without a standby.' : this.behind ? 'It has every change, and the standby copies what it missed.' : 'In the real system the standby has taken over by now.'],
    }[id][kind === 'bad' ? 0 : 1];
    if (id === 'standby' && kind === 'ok' && this.up('db')) this.behind = false;
    if (id === 'db' && kind === 'ok' && this.up('standby')) this.behind = false;
    return [`${text} ${more}`.trim(), kind];
  }

  crash() {
    if (this.servers === 1) { this.servers = SERVERS; return ['Two new app servers start. They have nothing to load.', 'ok']; }
    this.servers--;
    return [`One app server dies. It held nothing that is missed. The balancer uses the other ${this.servers === 1 ? 'one' : this.servers}.`, 'bad'];
  }

  // ---- shared pieces ----
  /** From the browser to an app server. Returns false if the request died on the way, or 'edge' if the CDN can answer. */
  *enter(text) {
    if (!this.up('cdn')) { this.last = 'No answer'; yield { from: 'browser', to: 'cdn', text, kind: 'bad', say: 'The CDN does not answer. Every request enters through it, so this part needs a way around it.' }; return false; }
    yield { from: 'browser', to: 'cdn', text, say: 'The request reaches the nearest CDN location, which ends the TLS connection.' };
    if (text === 'GET' && this.edge) return 'edge';
    if (!this.up('lb')) { yield { from: 'cdn', to: 'lb', text, kind: 'bad', say: 'The load balancer does not answer. The CDN returns an error.' }; yield* this.reply('cdn', '502', 'bad', 'The browser shows an error page.'); return false; }
    yield { from: 'cdn', to: 'lb', text, say: text === 'GET' ? 'The CDN has no fresh copy, so it passes the request on.' : 'The CDN never keeps answers to POST or DELETE. It passes the request on.' };
    yield { from: 'lb', to: 'app', text, say: this.servers === 1 ? 'The balancer sends it to the one healthy app server.' : `The balancer picks one of ${this.servers} healthy app servers.` };
    return true;
  }

  *reply(from, status, kind, say) {
    yield { from, to: 'browser', text: status, kind, say };
    this.last = status;
  }

  /** One change in the database, copied to the standby. `change` runs when the database has it. Returns false if it does not answer. */
  *commit(text, say, change) {
    if (!this.up('db')) { yield { from: 'app', to: 'db', text, kind: 'bad', say: 'The database does not answer. Nothing was changed.' }; return false; }
    yield { from: 'app', to: 'db', text, say };
    change();
    if (this.up('standby')) yield { from: 'db', to: 'standby', text: 'log', say: 'The database waits until the standby has the change on disk. From now on it survives the loss of a machine.' };
    else { this.behind = true; yield { at: 'db', kind: 'bad', say: 'The standby is away. The database commits alone, so for now this change exists on one machine.' }; }
    return true;
  }

  /** The app server that is saving dies. The balancer goes on with the others. */
  *die(say) {
    yield { at: 'app', kind: 'bad', say: `The app server dies here. ${say}` };
    if (--this.servers < 1) this.servers = SERVERS;
    yield* this.reply('lb', '502', 'bad', 'The author sees an error, and does not know whether the paste exists. The program that sent it should try again with the same key.');
  }

  drop(p) { this.pastes = this.pastes.filter(x => x !== p); }

  // ---- what the learner can send ----
  *create() {
    const p = this.failed = { code: codeOf(this.made), large: this.large, row: null, object: false, told: false };
    if (!(yield* this.enter('POST'))) return;
    yield { at: 'app', say: `The app server reads the whole text first, counts its bytes, checks that it is UTF-8, and compresses it. ${this.large ? 'It is over 8 KB, so it belongs in the object store.' : 'It is under 8 KB, so it fits in the row.'} It draws a code of 16 characters.` };
    yield* this.save(p, this.dies);
  }

  /** Stores the paste and answers. A new row becomes the newest paste. */
  *save(p, dies) {
    const add = row => () => { p.row = row; this.pastes.push(p); this.p = p; this.failed = null; this.made++; this.edge = false; this.kept.add(p.code); };
    if (!p.large) {
      if (!(yield* this.commit('INSERT', 'One insert holds the text and everything about it. There is no second system, so there is no "half saved".', add('ready')))) { yield* this.reply('app', '503', 'bad', 'The author reads "not saved, try again".'); return; }
      if (dies === 1) { yield* this.die('The paste is saved, but nobody was told.'); return; }
    } else {
      if (!(yield* this.commit('INSERT', 'First a pending row: "a text will come, at this key". It says that it may be destroyed in an hour. Readers never see a pending row.', add('pending')))) { yield* this.reply('app', '503', 'bad', 'The author reads "not saved, try again".'); return; }
      if (dies === 1) { yield* this.die('A pending row stays behind.'); return; }
      if (!(yield* this.upload(p, dies))) return;
    }
    yield* this.told(p);
  }

  /** The second and third write of a large paste. */
  *upload(p, dies) {
    if (!this.up('store')) {
      yield { from: 'app', to: 'store', text: 'PUT', kind: 'bad', say: 'The object store does not answer. The app server gives up after two tries.' };
      yield* this.reply('app', '503', 'bad', 'The author reads "not saved, try again". The pending row stays, and will be cleaned if nobody tries again.');
      return false;
    }
    yield { from: 'app', to: 'store', text: 'PUT', say: p.object ? 'The same text goes to the same key again. That changes nothing.' : 'The compressed text goes to the key that the row names.' };
    p.object = true;
    if (dies === 2) { yield* this.die('The text is stored, and the row still says "pending".'); return false; }
    if (!(yield* this.commit('UPDATE', 'The row becomes ready, but only if its hour is not over. The ten minutes of the paste start now.', () => { p.row = 'ready'; }))) { yield* this.reply('app', '503', 'bad', 'The author reads "not saved, try again". The row is still pending.'); return false; }
    if (dies === 3) { yield* this.die('The paste is saved, but nobody was told.'); return false; }
    return true;
  }

  *told(p) {
    yield* this.reply('app', '201', 'ok', `The author gets paste.example/${p.code}.`);
    p.told = true;
  }

  *retry() {
    const p = this.failed ?? this.p;
    if (!p || p.told) { yield { at: 'browser', say: p ? 'There is nothing to try again: the author has the link of the newest paste.' : 'There is nothing to try again. Create a paste first.' }; return; }
    if (!(yield* this.enter('POST'))) return;
    if (!this.up('db')) { yield { from: 'app', to: 'db', text: 'INSERT', kind: 'bad', say: 'The database does not answer. Nothing was changed.' }; yield* this.reply('app', '503', 'bad', 'The author waits and tries again, always with the same key.'); return; }
    if (!p.row) {
      yield { at: 'app', say: 'The same text with the same Idempotency-Key. No row has this key: the first try stored nothing, or was cleaned since. So this is saved as a new paste.' };
      yield* this.save(this.failed = { ...p, code: codeOf(this.made), object: false }, 0);
      return;
    }
    yield { from: 'app', to: 'db', text: 'INSERT', say: 'The insert is refused: there is a row with the same Idempotency-Key. The app server reads it and goes on from there.' };
    if (p.row === 'late') { yield* this.reply('app', '503', 'bad', 'The hour of the pending row is over, and the cleaner owns it now. After its next run a new try will work.'); return; }
    if (p.row === 'pending' && !(yield* this.upload(p, 0))) return;
    if (p.row === 'ended') { yield* this.reply('app', '201', '', 'The paste was saved the first time. The answer repeats its link and its end, which has passed.'); p.told = true; return; }
    yield* this.told(p);
  }

  *view() {
    const p = this.p;
    if (!p) { yield { at: 'browser', say: 'There is no paste yet. Create one first.' }; return; }
    if (!p.told) yield { at: 'browser', say: 'Nobody has been given this link. We ask for it all the same, to see what the system would say.' };
    const way = yield* this.enter('GET');
    if (!way) return;
    if (way === 'edge') {
      yield* this.reply('cdn', '200', 'ok', 'The CDN answers from its copy, which is less than 30 seconds old. Our servers do not see this view.');
      if (p.row !== 'ready') yield { at: 'browser', kind: 'bad', say: 'The paste was deleted, and yet it could be read: a copy was still fresh. The promise is "within a minute", not "at once".' };
      return;
    }
    if (!this.up('db')) { yield { from: 'app', to: 'db', text: 'SELECT', kind: 'bad', say: 'The database does not answer.' }; yield* this.reply('app', '503', 'bad', 'The reader is asked to try again. Without the row nobody knows whether the paste may still be shown.'); return; }
    yield { from: 'app', to: 'db', text: 'SELECT', say: 'One lookup by code. The query itself refuses rows that are pending or past their end.' };
    if (p.row !== 'ready') {
      const why = { pending: 'The row is still pending, so it is as if it did not exist.', late: 'The row is still pending, so it is as if it did not exist.', ended: 'The paste has ended. Its text may still be on disk, and nobody gets it.' }[p.row] ?? 'There is no such row.';
      yield* this.reply('app', '404', '', `${why} The page says: "nothing here, or no longer". The CDN may repeat that for 5 seconds, which are over before your next click.`);
      return;
    }
    if (p.large) {
      yield { from: 'db', to: 'app', text: 'key', say: 'The row comes back. It says where the text is, and how many seconds are left.' };
      if (!this.up('store')) { yield { from: 'app', to: 'store', text: 'GET', kind: 'bad', say: 'The object store does not answer.' }; yield* this.reply('app', '503', 'bad', 'The paste exists, but its text cannot be reached now. Small pastes still work.'); return; }
      yield { from: 'app', to: 'store', text: 'GET', say: 'The app server fetches the compressed text.' };
      yield { from: 'store', to: 'app', text: 'text', say: 'The text comes back.' };
    } else yield { from: 'db', to: 'app', text: 'text', say: 'The row comes back with the text in it, and with the seconds that are left.' };
    this.edge = true;
    yield* this.reply('app', '200', 'ok', 'The reader sees the text. The CDN may keep it for 30 seconds, or for the time left if that is shorter.');
  }

  *remove() {
    const p = this.p;
    if (!p || !p.told || p.row !== 'ready') { yield { at: 'browser', say: !p ? 'There is no paste to delete. Create one first.' : p.row !== 'ready' ? 'The newest paste is not readable, so there is nothing to delete.' : 'The author has no link yet, so there is nothing to click on. Try again first.' }; return; }
    if (!(yield* this.enter('DELETE'))) return;
    if (!(yield* this.commit('UPDATE', 'The paste must belong to this account. Deleting only sets its end to "now". The worker does the rest.', () => { p.row = 'ended'; }))) { yield* this.reply('app', '503', 'bad', 'Not deleted. The author is told so, and must try again.'); return; }
    yield* this.reply('app', '204', 'ok', this.edge ? 'Done. A copy in the CDN or in a browser may be shown for 30 seconds more.' : 'Done. From now on the database refuses it.');
  }

  *halfMinute() {
    yield { at: 'cdn', say: 'Half a minute passes. Every copy outside our servers is too old to be used.' };
    this.edge = false;
  }

  *tenMinutes() {
    yield { at: 'db', say: this.pastes.some(p => p.row === 'ready') ? 'Ten minutes pass, and the paste reaches its end. Nothing is deleted at this moment: the query simply no longer accepts the row.' : 'Ten minutes pass. No paste could be read before, so nothing ends.' };
    this.edge = false;
    for (const p of this.pastes) if (p.row === 'ready') p.row = 'ended';
  }

  *hour() {
    yield { at: 'db', say: `An hour passes. ${this.pastes.some(p => p.row === 'pending') ? 'Nobody finished the pending row, so from now on it may be destroyed.' : this.pastes.some(p => p.row === 'ready') ? 'The paste ended long before.' : 'No paste could be read before, so nothing ends.'}` };
    this.edge = false;
    for (const p of this.pastes) p.row = { ready: 'ended', pending: 'late' }[p.row] ?? p.row;
  }

  *clean() {
    const due = this.pastes.filter(p => p.row === 'ended' || p.row === 'late');
    if (!this.up('worker')) { yield { at: 'worker', kind: 'bad', say: `The worker is stopped. ${due.length ? 'What has ended stays on disk, and no reader can get it.' : 'Nothing waits for it.'}` }; return; }
    yield { at: 'worker', say: 'The worker runs every minute, and takes only what ended more than a minute ago. So say that two minutes have passed.' };
    this.edge = false;
    if (!this.up('db')) { yield { from: 'worker', to: 'db', text: 'SELECT', kind: 'bad', say: 'The database does not answer. The worker tries again in a minute.' }; return; }
    yield { from: 'worker', to: 'db', text: 'SELECT', say: due.length ? `It asks for rows past their end, and gets ${due.length}.` : `It asks for rows past their end. There are none.${this.pastes.some(p => p.row === 'pending') ? ' The pending row still has time.' : ''}` };
    if (!due.length) return;
    const objects = due.filter(p => p.object), blocked = objects.length > 0 && !this.up('store');
    if (blocked) yield { from: 'worker', to: 'store', text: 'DELETE', kind: 'bad', say: 'The object store does not answer. Rows that name an object stay, or nobody would know that the object exists.' };
    else if (objects.length) {
      yield { from: 'worker', to: 'store', text: 'DELETE', say: 'First the objects. If the worker dies after this, the rows are still there, and the next run deletes again. That does no harm.' };
      for (const p of objects) p.object = false;
    }
    const rows = due.filter(p => !p.object);
    if (!rows.length) return;
    yield { from: 'worker', to: 'db', text: 'DELETE', say: 'Then the rows. No code needs to be kept: with 16 characters, chance will not draw it again.' };
    if (!this.up('standby')) this.behind = true;
    for (const p of rows) { p.row = null; this.drop(p); }
    yield { at: 'backup', say: 'What was in the rows, with the small texts, stays in the backups until they are 14 days old. Say so in the privacy policy.' };
  }

  *fortnight() {
    const gone = [...this.kept].some(code => !this.pastes.some(p => p.code === code));
    yield { at: 'backup', say: `Two weeks pass. ${gone ? 'The last backups that held the destroyed rows are thrown away. Now those texts exist nowhere in our system.' : 'No row was destroyed before, so no backup has more than the database.'}` };
    this.edge = false;
    for (const p of this.pastes) p.row = { ready: 'ended', pending: 'late' }[p.row] ?? p.row;
    this.kept = new Set(this.pastes.map(p => p.code));
  }
}

const ROW = { pending: 'Row: pending', late: 'Row: pending', ready: 'Row: ready', ended: 'Row: ended' };
class PastebinTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow one paste, hop by hop. Or send your own requests, stop a part, and let an app server die while it saves a new paste.';
  World = Pastebin;
  cards = [
    ['browser', 'Browser', 'author or reader', null], ['cdn', 'CDN', 'copies, up to 30 s', 'Stop'], ['lb', 'Load balancer', 'finds healthy servers', 'Stop'],
    ['store', 'Object store', 'texts over 8 KB', 'Stop'], ['app', 'App servers', 'keep nothing', 'Crash one'], ['standby', 'Standby', 'takes over', 'Stop'],
    ['worker', 'Worker', 'destroys what ended', 'Stop'], ['db', 'Database', 'rows, small texts', 'Stop'], ['backup', 'Backups', 'kept for 14 days', null],
  ];
  wires = [['browser', 'cdn'], ['cdn', 'lb'], ['lb', 'app'], ['app', 'store'], ['app', 'db'], ['db', 'standby'], ['db', 'backup'], ['worker', 'db'], ['worker', 'store']];
  actions = [['create', 'New paste'], ['retry', 'Try again'], ['view', 'View'], ['remove', 'Delete'], ['clean', 'Run the worker'], ['halfMinute', 'Wait 30 s'], ['tenMinutes', 'Wait 10 min'], ['hour', 'Wait an hour'], ['fortnight', 'Wait 14 days']];
  script = ['create', 'view', 'view', 'tenMinutes', 'view', 'clean', 'create', 'remove', 'view', 'clean', 'fortnight'];

  controls() {
    return [...super.controls(),
      this.choice('Next new paste', [[false, 'Small'], [true, 'Large']], false, v => { this.large = v; this.setup(); }),
      this.choice('While saving it, the server dies', [[0, 'Never'], [1, 'After write 1'], [2, 'After write 2'], [3, 'After write 3']], 0, v => { this.dies = v; this.setup(); })];
  }
  setup() {
    this.world.large = !!this.large;
    this.world.dies = this.dies ?? 0;
  }
  holds(w) {
    const count = (n, one) => (n ? `${n} ${one}${n === 1 ? '' : 's'}` : 'Empty');
    const due = w.pastes.filter(p => p.row === 'ended' || p.row === 'late').length;
    const rows = w.pastes.length;
    return {
      browser: w.last ? `Last: ${w.last}` : 'Nothing yet',
      cdn: w.edge ? 'Keeps a copy' : 'Passes it on',
      lb: `${w.servers} healthy`,
      store: count(w.pastes.filter(p => p.object).length, 'text'),
      app: w.servers === SERVERS ? 'All 3 run' : `${w.servers} of 3 run`,
      standby: w.behind ? 'Behind' : 'Same rows',
      worker: due ? `${due} to destroy` : 'Nothing to do',
      db: rows > 1 ? `${rows} rows` : rows ? ROW[w.pastes[0].row] : 'Empty',
      backup: count(w.kept.size, 'row'),
    };
  }
}
define('tour-pastebin', PastebinTour);
