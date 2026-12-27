// The finished design of chapter 11.7. Ana and Ben are in one chat. Time is kept in seconds.
import { h } from '../app/dom.js';
import { define } from './base.js';
import { Tour, World } from './tour.js';

// How long, in seconds. BEAT: heartbeat. CONN: registry entry. HEAD: cached head.
const ACT = 10, JOB = 5, BEAT = 30, CONN = 90, HEAD = 60, DAY = 86400, MONTH = 30 * DAY, OLD = 90 * DAY;
const NAME = { ana: 'Ana', ben: 'Ben' }, OTHER = { ana: 'ben', ben: 'ana' };
const GW = { gw1: 'gateway 1', gw2: 'gateway 2' };
const count = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const span = seqs => !seqs.length ? 'none' : seqs.length === 1 ? `${seqs[0]}` : `${Math.min(...seqs)}-${Math.max(...seqs)}`;
const entries = seqs => `${seqs.length === 1 ? 'entry' : 'entries'} ${span(seqs)}`;
const Entries = seqs => entries(seqs).replace('e', 'E');
const two = n => String(n).padStart(2, '0');
export const clock = s => `day ${Math.floor(s / DAY)}, ${two(Math.floor(s % DAY / 3600))}:${two(Math.floor(s % 3600 / 60))}:${two(s % 60)}`;

const phone = (name, gw, beat) => ({
  name, gw, beat,
  have: 0,            // the seq up to which it has everything
  log: new Map(),     // seq -> entry, also the ones after a gap
  screen: [],         // the seqs that it has put in their place
  waiting: [],        // messages with a clock: { id, at }
  failed: [],         // messages that it has stopped repeating
  sees: { delivered: 0, read: 0 },   // the marks of the other person
  owed: false,        // a sync that did not get through
});

/**
 * The design with no drawing. The shard holds rows, jobs and marks; Redis holds `conn` and `head`.
 * The fast path reads `conn` and sends; a phone notices a loss only by its own position.
 */
export class Messaging extends World {
  parts = { gw1: 'Gateway 1', gw2: 'Gateway 2', chat: 'The chat servers', redis: 'Redis', db: 'The shard', pusher: 'The pushers', notify: 'The notification service', objects: 'Object storage', archiver: 'The archiver', ben: 'Ben\'s phone' };
  fault = '';          // '', 'lost', 'answer' or 'vanish'
  once = '';           // 'lost' for the next message only, set by the story
  woke = false;        // the chat servers or the shard have just come back
  now = 0;
  lastSeq = 0;         // chats.last_seq
  rows = [];           // entries in the shard: { seq, sender, id, at }
  objects = new Map(); // 'month n' -> entries
  jobs = [];           // push jobs: { seq, sender, due }
  delivered = { ana: 0, ben: 0 };
  read = { ana: 0, ben: 0 };
  marks = {};          // marks that a gateway has not yet passed on
  conn = {};           // Redis: user -> { gw, at }
  head = null;         // Redis: { seq, at }
  phones = { ana: phone('ana', 'gw1', BEAT), ben: phone('ben', 'gw2', BEAT) };
  confirmed = new Map();   // id -> seq, for every message that got its "sent"
  pushes = 0;
  made = 0;

  constructor() {
    super();
    for (const u of ['ana', 'ben']) this.conn[u] = { gw: this.phones[u].gw, at: 0 };
  }

  reachable(u) { return u === 'ana' || (this.up('ben') && this.fault !== 'vanish'); }
  connected(u) { const { gw } = this.phones[u]; return this.reachable(u) && !!gw && this.up(gw); }
  online(u) { return !!this.conn[u]; }
  archived() { return [...this.objects.values()].flat(); }
  /** Rows of a month of 30 days that ended more than 90 days ago. */
  old() { return this.rows.filter(r => this.now - (Math.floor(r.at / MONTH) + 1) * MONTH > OLD); }
  ticks(u, seq) { const { sees } = this.phones[u]; return sees.read >= seq ? 'blue ticks' : sees.delivered >= seq ? 'two ticks' : 'one tick'; }

  /** Heartbeats and expiry. */
  elapse(seconds) {
    this.now += seconds;
    for (const u of ['ana', 'ben']) {
      const p = this.phones[u];
      if (!this.connected(u) || p.beat > this.now) continue;
      const last = p.beat + Math.floor((this.now - p.beat) / BEAT) * BEAT;
      p.beat = last + BEAT;
      if (this.up('redis')) this.conn[u] = { gw: p.gw, at: last };
    }
    for (const u of Object.keys(this.conn)) if (this.now - this.conn[u].at >= CONN) delete this.conn[u];
    if (this.head && this.now - this.head.at >= HEAD) this.head = null;
    for (const p of Object.values(this.phones)) {
      const late = p.waiting.filter(m => this.now - m.at >= DAY);
      p.waiting = p.waiting.filter(m => !late.includes(m));
      p.failed.push(...late);
    }
  }

  // ---- stopping and starting ----
  toggle(id) {
    if (id === 'ben') return this.benButton();
    const [text, kind] = super.toggle(id), off = kind === 'bad';
    let more = '';
    if (GW[id] && off) {
      for (const p of Object.values(this.phones)) if (p.gw === id) p.gw = null;
      for (const u of Object.keys(this.marks)) if (this.marks[u].gw === id) delete this.marks[u];
    }
    if (id === 'redis' && off) { this.conn = {}; this.head = null; }
    if ((id === 'chat' || id === 'db') && !off) this.woke = true;
    if (id === 'db' && off && this.head) more = ' A head that Redis still holds can still answer "nothing new".';
    return [`${text} ${this.about(id, off)}${more}`, kind];
  }

  benButton() {
    const p = this.phones.ben, silent = this.fault === 'vanish';
    if (this.down.delete('ben')) return [`Ben's phone: the app is back.${silent ? ' It still has no network.' : ''}`, 'ok'];
    this.down.add('ben');
    p.gw = null;
    if (silent) return ['Ben\'s phone: offline. Its network was gone already, so no close reaches a gateway.', 'bad'];
    const had = this.online('ben');
    delete this.conn.ben;
    return [`Ben's phone: offline. It closes its connection${had ? ', and its registry entry is removed' : ''}.`, 'bad'];
  }

  about(id, off) {
    const gw = ['It takes connections again. Phones that have a connection keep it.', 'Its connections are cut. A phone with a network goes to the other gateway, if that one runs.'];
    return {
      gw1: gw, gw2: gw,
      chat: ['Phones can send and sync again.', 'No message is stored and no sync is answered. Phones keep their messages and try again.'],
      redis: ['It starts empty. Each connected phone writes its entry again within 30 seconds.', 'The registry and the heads are gone. No fast path, but nothing that is stored is lost.'],
      db: ['Every committed row is there.', 'No new message is stored: the answer is try_again. Committed rows are kept.'],
      pusher: ['They take the jobs that are due.', 'Push jobs wait in the shard. Messages still flow.'],
      notify: ['Pushes can be handed over again.', 'No push can be handed over. The jobs stay.'],
      objects: ['Every object is there.', 'Archived history cannot be read, and nothing is archived. New messages are not affected.'],
      archiver: ['It moves old entries again.', 'Old rows stay in the shard. Nothing is lost.'],
    }[id][off ? 1 : 0];
  }

  /** The learner's setting. Returns a sentence when the change does something at once. */
  setFault(fault) {
    const was = this.fault;
    this.fault = fault;
    if (was === fault) return '';
    if (!this.up('ben') && (fault === 'vanish' || was === 'vanish')) {
      return fault === 'vanish' ? 'Ben\'s phone is offline already, and now it has no network either.' : 'Ben\'s network is back. The phone is still offline.';
    }
    if (fault === 'vanish') return 'Ben\'s network vanishes. The phone sends no goodbye, so no gateway is told.';
    if (was !== 'vanish') return '';
    this.phones.ben.gw = null;   // the old socket is dead
    return 'Ben\'s network is back. The old connection is dead, so the phone needs a new one.';
  }

  // ---- what a person does ----
  *write() { yield* this.compose('ana'); }
  *reply() { yield* this.compose('ben'); }

  *compose(u) {
    this.elapse(ACT);
    const p = this.phones[u], id = `${u[0]}${++this.made}`, m = { id, at: this.now };
    p.waiting.push(m);
    yield { at: u, say: `${NAME[u]} writes. The phone makes the id ${id} and shows the message with a clock.` };
    if (!this.connected(u)) {
      yield { at: u, kind: 'bad', say: `${this.reachable(u) ? 'The phone has no gateway to talk to' : `${NAME[u]}'s phone ${this.up(u) ? 'has no network' : 'is offline'}`}. The message waits on the phone with its clock.` };
    } else yield* this.send(u, m);
    this.elapse(JOB);
    yield* this.work();
  }

  *again() {
    this.elapse(ACT);
    const m = this.phones.ana.waiting[0];
    if (!m) { yield { at: 'ana', say: 'No message of Ana\'s waits for an answer. Choose "Answer to Ana is lost", then press "Ana writes".' }; return; }
    if (!this.connected('ana')) { yield { at: 'ana', kind: 'bad', say: 'Ana\'s phone has no gateway to talk to. The message keeps its clock.' }; return; }
    yield { at: 'ana', say: `Ana's phone has no "sent" for ${m.id}. It sends it again, with the same id.` };
    yield* this.send('ana', m);
    this.elapse(JOB);
    yield* this.work();
  }

  /** One message from the phone of u, which is connected. */
  *send(u, m) {
    const p = this.phones[u], gw = p.gw, Who = NAME[u];
    yield { from: u, to: gw, text: `send ${m.id}`, say: `${Who}'s phone sends ${m.id} over its WebSocket to ${GW[gw]}.` };
    if (!this.up('chat')) {
      yield { from: gw, to: 'chat', text: m.id, kind: 'bad', say: 'No chat server answers.' };
      yield { from: gw, to: u, text: 'try_again', kind: 'bad', say: `try_again. ${m.id} is not stored. It keeps its clock and will be sent again with the same id.` };
      return;
    }
    yield { from: gw, to: 'chat', text: m.id, say: 'The gateway passes it to a chat server.' };
    if (!this.up('db')) {
      yield { from: 'chat', to: 'db', text: 'BEGIN', kind: 'bad', say: 'The shard of this chat does not answer.' };
      yield { from: 'chat', to: gw, text: 'try_again', kind: 'bad', say: 'The chat server cannot store it, so it says try_again.' };
      yield { from: gw, to: u, text: 'try_again', kind: 'bad', say: `try_again. ${m.id} keeps its clock and will be sent again with the same id.` };
      return;
    }
    let row = this.rows.find(r => r.sender === u && r.id === m.id);
    if (row) yield { from: 'chat', to: 'db', text: 'same id', say: `The shard has ${m.id} from ${Who} already, as seq ${row.seq}. The unique rule makes the repeat return that seq. No second entry, and no number is used up.` };
    else {
      row = { seq: ++this.lastSeq, sender: u, id: m.id, at: this.now };
      this.rows.push(row);
      this.jobs.push({ seq: row.seq, sender: u, due: this.now + JOB });
      yield { from: 'chat', to: 'db', text: 'COMMIT', say: `One transaction locks the row of the chat and checks that the sender is a member. Then last_seq becomes ${row.seq}, the entry is inserted, and a push job is added, due in 5 s. The commit waits for one replica.` };
    }
    if (this.up('redis')) {
      this.head = { seq: this.lastSeq, at: this.now };
      yield { from: 'chat', to: 'redis', text: `head ${this.lastSeq}`, say: `The head of the chat in Redis is set to ${this.lastSeq}. It lives 60 s.` };
    }
    if (this.fault === 'answer' && u === 'ana') {
      yield { from: 'chat', to: gw, text: `sent ${row.seq}`, say: 'The chat server answers "sent".' };
      yield { from: gw, to: u, text: `sent ${row.seq}`, kind: 'bad', say: `The answer is lost on its way. The entry is stored as seq ${row.seq}, but Ana's phone cannot know that: ${m.id} keeps its clock.` };
    } else {
      yield { from: 'chat', to: gw, text: `sent ${row.seq}`, kind: 'ok', say: 'Stored, so the chat server answers "sent".' };
      const before = p.have;
      this.receive(u, row);
      yield { from: gw, to: u, text: `sent ${row.seq}`, kind: 'ok', say: `"sent", seq ${row.seq}: the clock becomes ${this.ticks(u, row.seq)}.${p.have < row.seq ? ` But the phone has only up to ${before}: there is a gap.` : ''}` };
      if (p.have < row.seq) yield* this.sync(u, 'The gap is filled at once.');
      else yield* this.got(u);
    }
    yield* this.deliver(OTHER[u], row);
    yield* this.flush();
  }

  /** The fast path. Nothing depends on it. */
  *deliver(u, row) {
    const Who = NAME[u], p = this.phones[u];
    if (!this.up('redis')) { yield { from: 'chat', to: 'redis', text: `${Who}?`, kind: 'bad', say: `Redis does not answer, so the chat server cannot tell where ${Who} is. There is no fast path. The entry is in the shard.` }; return; }
    const c = this.conn[u];
    yield { from: 'chat', to: 'redis', text: `${Who}?`, say: c ? `Where is ${Who}? The registry says ${GW[c.gw]}.` : `Where is ${Who}? The registry has no entry for ${Who}, so there is nobody to pass entry ${row.seq} to now.` };
    if (!c) return;
    const lost = this.fault === 'lost' || this.once === 'lost';
    this.once = '';
    if (lost) { yield { from: 'chat', to: c.gw, text: `entry ${row.seq}`, kind: 'bad', say: `The fast path loses entry ${row.seq} on the way to ${GW[c.gw]}. Nobody is told.` }; return; }
    if (!this.up(c.gw)) { yield { from: 'chat', to: c.gw, text: `entry ${row.seq}`, kind: 'bad', say: `The registry still says ${GW[c.gw]}, which is stopped. This attempt fails.` }; return; }
    yield { from: 'chat', to: c.gw, text: `entry ${row.seq}`, say: `The chat server passes entry ${row.seq} to ${GW[c.gw]}.` };
    if (!this.connected(u) || p.gw !== c.gw) {
      yield { from: c.gw, to: u, text: `entry ${row.seq}`, kind: 'bad', say: `The gateway writes into a connection that is dead. No "got" comes back, so ${Who}'s delivered mark stays at ${this.delivered[u]}.` };
      return;
    }
    const before = p.have;
    this.receive(u, row);
    yield { from: c.gw, to: u, text: `entry ${row.seq}`, kind: 'ok', say: before >= row.seq ? `${Who}'s phone has entry ${row.seq} already, so it shows nothing new.` : p.have >= row.seq ? `${Who}'s phone stores entry ${row.seq} and shows it.` : `${Who}'s phone has up to ${before} and receives ${row.seq}: a gap. It holds ${row.seq} back.` };
    if (p.have < row.seq) yield* this.sync(u, 'The gap is filled at once.');
    else yield* this.got(u);
  }

  receive(u, row) {
    const p = this.phones[u];
    p.log.set(row.seq, row);
    while (p.log.has(p.have + 1)) p.screen.push(++p.have);
    if (row.sender !== u) return;
    p.waiting = p.waiting.filter(m => m.id !== row.id);
    p.failed = p.failed.filter(m => m.id !== row.id);
    this.confirmed.set(row.id, row.seq);
  }

  /** "got": the phone says up to where it has everything. */
  *got(u) {
    const p = this.phones[u];
    yield { from: u, to: p.gw, text: `got ${p.have}`, say: `${NAME[u]}'s phone answers "got ${p.have}": it has everything up to ${p.have}.` };
    this.mark(u, 'delivered', p.have);
  }

  mark(u, kind, seq) {
    const m = this.marks[u] ??= { gw: this.phones[u].gw };
    m.gw = this.phones[u].gw;
    m[kind] = Math.max(m[kind] ?? 0, seq);
  }

  /** The gateways send marks on, in batches every 2 s. */
  *flush() {
    for (const u of Object.keys(this.marks)) {
      const m = this.marks[u], fresh = ['delivered', 'read'].filter(k => m[k] > this[k][u]);
      if (!fresh.length) { delete this.marks[u]; continue; }
      const what = fresh.map(k => `${k} ${m[k]}`).join(', ');
      if (!this.up('chat')) { yield { from: m.gw, to: 'chat', text: what, kind: 'bad', say: `No chat server takes the mark "${what}" of ${NAME[u]}. The gateway keeps it for a later batch.` }; continue; }
      yield { from: m.gw, to: 'chat', text: what, say: `The gateway's next batch of marks has "${what}" for ${NAME[u]}.` };
      if (!this.up('db')) { yield { from: 'chat', to: 'db', text: what, kind: 'bad', say: 'The shard does not answer. The mark is not saved yet.' }; continue; }
      fresh.forEach(k => { this[k][u] = m[k]; });
      delete this.marks[u];
      yield { from: 'chat', to: 'db', text: what, say: `${NAME[u]}'s marks in chat_members: delivered ${this.delivered[u]}, read ${this.read[u]}. A mark never moves back.` };
      yield* this.receipt(OTHER[u]);
    }
  }

  /** Tells the sender about the other person's marks. A fast path too. */
  *receipt(u) {
    const p = this.phones[u], c = this.conn[u], o = OTHER[u];
    if (!this.up('redis') || !c || c.gw !== p.gw || !this.connected(u)) return;
    // only when a tick of one of their messages changes
    const changes = [...this.rows, ...this.archived()].some(r => r.sender === u
      && ['delivered', 'read'].some(k => r.seq > p.sees[k] && r.seq <= this[k][o]));
    if (!changes) return;
    yield { from: 'chat', to: c.gw, text: 'receipt', say: `The chat server passes the receipt towards ${NAME[u]}.` };
    this.see(u);
    yield { from: c.gw, to: u, text: 'receipt', kind: 'ok', say: `${NAME[u]}'s phone learns that ${NAME[o]} has received up to ${p.sees.delivered}${p.sees.read ? ` and read up to ${p.sees.read}` : ''}.` };
  }

  see(u) {
    const s = this.phones[u].sees, o = OTHER[u];
    s.delivered = Math.max(s.delivered, this.delivered[o]);
    s.read = Math.max(s.read, this.read[o]);
  }

  // ---- catching up ----
  /** The phone sends its position; the server compares it with the head. */
  *sync(u, why) {
    const p = this.phones[u], gw = p.gw, Who = NAME[u];
    p.owed = true;
    yield { from: u, to: gw, text: `have ${p.have}`, say: `${why} ${Who}'s phone sends its position: it has everything up to ${p.have}.` };
    if (!this.up('chat')) { yield { from: gw, to: 'chat', text: 'sync', kind: 'bad', say: `No chat server answers the sync of ${Who}'s phone. It will ask again.` }; return; }
    yield { from: gw, to: 'chat', text: 'sync', say: 'A chat server takes the sync.' };
    let head = this.up('redis') ? this.head?.seq : undefined;
    if (head !== undefined) yield { from: 'redis', to: 'chat', text: `head ${head}`, say: `The head in Redis says that the chat is at seq ${head}.` };
    else {
      if (!this.up('db')) { yield* this.sorry(u, 'db', 'The shard does not answer'); return; }
      head = this.lastSeq;
      if (this.up('redis')) this.head = { seq: head, at: this.now };
      yield { from: 'db', to: 'chat', text: `last_seq ${head}`, say: `${this.up('redis') ? 'Redis has no head for the chat' : 'Redis does not answer'}, so the chat server reads it from the shard: ${head}.` };
    }
    if (head > p.have) {
      if (!this.up('db')) { yield* this.sorry(u, 'db', 'The shard does not answer'); return; }
      const after = p.have, old = this.archived().filter(r => r.seq > after), rows = this.rows.filter(r => r.seq > after);
      yield { from: 'chat', to: 'db', text: `after ${after}`, say: `The head is past ${after}, so the chat server reads what comes after ${after}.${old.length ? ' Some of it is not in the shard any more.' : ''}` };
      if (old.length) {
        if (!this.up('objects')) { yield* this.sorry(u, 'objects', 'Object storage does not answer, and the older entries are only there'); return; }
        yield { from: 'objects', to: 'chat', text: span(old.map(r => r.seq)), say: `${Entries(old.map(r => r.seq))} from object storage.` };
      }
      const list = [...old, ...rows].sort((a, b) => a.seq - b.seq);
      const got = entries(list.map(r => r.seq));
      yield { from: 'chat', to: gw, text: got, say: `The chat server sends ${got}.` };
      list.forEach(r => this.receive(u, r));
      if (this.up('db')) this.see(u);
      p.owed = false;
      yield { from: gw, to: u, text: got, kind: 'ok', say: `${Who}'s phone puts what it received in order by seq. It now has everything up to ${p.have}.` };
    } else {
      p.owed = false;
      if (this.up('db')) this.see(u);
      yield { from: 'chat', to: gw, text: 'nothing new', say: 'The position is not behind the head.' };
      yield { from: gw, to: u, text: 'nothing new', kind: 'ok', say: `Nothing is missing on ${Who}'s phone.` };
    }
    if (p.have > this.delivered[u]) yield* this.got(u);
    yield* this.flush();
  }

  *sorry(u, part, why) {
    const gw = this.phones[u].gw;
    yield { from: 'chat', to: part, text: 'read', kind: 'bad', say: `${why}.` };
    yield { from: 'chat', to: gw, text: 'try_again', kind: 'bad', say: 'The chat server answers try_again.' };
    yield { from: gw, to: u, text: 'try_again', kind: 'bad', say: `${NAME[u]}'s phone gets try_again. It keeps its position and will ask again.` };
  }

  /** Sends what waits on the phone, then asks for what it missed. */
  *catchUp(u, why, ask = true) {
    for (const m of [...this.phones[u].waiting]) {
      if (!this.phones[u].waiting.includes(m)) continue;
      yield { at: u, say: `${NAME[u]}'s phone still has ${m.id} with a clock, and sends it with the same id.` };
      yield* this.send(u, m);
    }
    if (ask || this.phones[u].owed) yield* this.sync(u, why);
  }

  *open() {
    this.elapse(ACT);
    const p = this.phones.ben;
    if (!this.connected('ben')) { yield { at: 'ben', kind: 'bad', say: `${this.reachable('ben') ? 'Ben\'s phone has no gateway to talk to' : `Ben's phone ${this.up('ben') ? 'has no network' : 'is offline'}`}. It shows only what it has, up to ${p.have}.` }; return; }
    yield { at: 'ben', say: 'Ben opens the chat.' };
    yield* this.catchUp('ben', 'The chat is open now.');
    if (p.have <= this.read.ben) { yield { at: 'ben', say: p.have ? `Ben has read up to ${this.read.ben} before. Nothing new to mark as read.` : 'Ben\'s phone has no entry to show yet.' }; return; }
    yield { from: 'ben', to: p.gw, text: `read ${p.have}`, say: `Ben sees the entries up to ${p.have}, so the phone sends "read ${p.have}".` };
    this.mark('ben', 'read', p.have);
    yield* this.flush();
  }

  *history() {
    this.elapse(ACT);
    if (!this.reachable('ben')) { yield { at: 'ben', kind: 'bad', say: `Ben's phone ${this.up('ben') ? 'has no network' : 'is offline'}, so it cannot ask for history.` }; return; }
    if (!this.lastSeq) { yield { at: 'ben', say: 'The chat has no entry yet. Press "Ana writes" first.' }; return; }
    if (!this.up('chat')) { yield { from: 'ben', to: 'chat', text: 'GET', kind: 'bad', say: 'No chat server answers the request for history.' }; return; }
    yield { from: 'ben', to: 'chat', text: 'GET', say: 'GET /v1/chats/7/entries?limit=100: plain HTTP, not the WebSocket.' };
    if (!this.up('db')) { yield { from: 'chat', to: 'db', text: 'read', kind: 'bad', say: 'The shard does not answer.' }; yield { from: 'chat', to: 'ben', text: '503', kind: 'bad', say: '503. No history for now.' }; return; }
    const old = this.archived(), rows = [...this.rows];
    yield { from: 'chat', to: 'db', text: 'read', say: rows.length ? `The shard has ${entries(rows.map(r => r.seq))}.` : 'The shard has no rows of this chat any more.' };
    if (old.length) {
      if (!this.up('objects')) { yield { from: 'chat', to: 'objects', text: 'get', kind: 'bad', say: 'Object storage does not answer.' }; yield { from: 'chat', to: 'ben', text: '503', kind: 'bad', say: `503. ${Entries(old.map(r => r.seq))} cannot be read for now. Nothing is lost.` }; return; }
      yield { from: 'objects', to: 'chat', text: span(old.map(r => r.seq)), say: `Object storage gives ${entries(old.map(r => r.seq))}.` };
    }
    const list = [...old, ...rows].sort((a, b) => a.seq - b.seq);
    list.forEach(r => this.receive('ben', r));
    yield { from: 'chat', to: 'ben', text: `200: ${span(list.map(r => r.seq))}`, kind: 'ok', say: `200 with ${entries(list.map(r => r.seq))}, in order.${old.length ? ' Old history is still readable.' : ''}` };
  }

  // ---- what happens by itself ----
  /** The push jobs that are due. */
  *push() {
    const due = this.jobs.filter(j => j.due <= this.now);
    if (due.length && !this.up('pusher')) {
      yield { at: 'db', kind: 'bad', say: `No pusher is running. ${count(due.length, 'push job')} ${due.length === 1 ? 'waits' : 'wait'} in the shard.` };
      return;
    }
    let refused = false;
    for (const job of due) {
      const u = OTHER[job.sender], Who = NAME[u];
      if (!this.up('db')) { yield { from: 'pusher', to: 'db', text: 'jobs?', kind: 'bad', say: 'The pusher cannot read the jobs: the shard does not answer.' }; return; }
      yield { from: 'pusher', to: 'db', text: `job ${job.seq}`, say: `A pusher takes the job for entry ${job.seq}, and reads ${Who}'s delivered mark.` };
      if (this.delivered[u] >= job.seq) {
        this.jobs.splice(this.jobs.indexOf(job), 1);
        yield { at: 'pusher', kind: 'ok', say: `${Who}'s delivered mark is ${this.delivered[u]}, not below ${job.seq}. Nothing to do: the job is removed.` };
        continue;
      }
      if (!this.up('notify') && refused) continue;
      if (!this.up('notify')) { refused = true; yield { from: 'pusher', to: 'notify', text: 'push', kind: 'bad', say: `The notification service does not answer. Each job that needs it stays, to be tried later.` }; continue; }
      this.jobs.splice(this.jobs.indexOf(job), 1);
      this.pushes++;
      yield { from: 'pusher', to: 'notify', text: 'push', say: `${Who}'s delivered mark is ${this.delivered[u]}, below ${job.seq}. The pusher hands a push for ${Who} to the notification service.` };
      if (!this.connected(u)) { yield { from: 'notify', to: u, text: 'push', kind: 'bad', say: this.reachable(u) ? `The push shows on ${Who}'s phone, but the phone has no gateway to sync with.` : `The push cannot reach ${Who}'s phone now. It can arrive only when the phone has a network again.` }; continue; }
      yield { from: 'notify', to: u, text: 'push', say: `The push reaches ${Who}'s phone.` };
      yield* this.sync(u, 'On a push, the phone checks.');
    }
  }

  /** A month that ended more than 90 days ago goes to object storage. Rows go only after the check. */
  *archive() {
    const old = this.old();
    if (!old.length) return;
    const what = `${count(old.length, 'entry', 'entries')} of a month that ended more than 90 days ago`;
    if (!this.up('archiver')) { yield { at: 'db', kind: 'bad', say: `The archiver is stopped. The shard keeps ${what}.` }; return; }
    if (!this.up('db')) { yield { from: 'archiver', to: 'db', text: 'old rows?', kind: 'bad', say: 'The archiver cannot read the shard.' }; return; }
    yield { from: 'archiver', to: 'db', text: 'old rows?', say: `The archiver finds ${what}.` };
    if (!this.up('objects')) { yield { from: 'archiver', to: 'objects', text: 'put', kind: 'bad', say: 'Object storage does not answer, so no row is deleted.' }; return; }
    for (const [month, list] of Map.groupBy(old, r => Math.floor(r.at / MONTH) + 1)) {
      const seqs = list.map(r => r.seq), key = `a/7/month-${month}/${list[0].seq}-${list.at(-1).seq}.gz`;
      this.objects.set(key, list);
      yield { from: 'archiver', to: 'objects', text: `put ${span(seqs)}`, say: `One object for this chat and month ${month}: ${key}.` };
      yield { from: 'objects', to: 'archiver', text: 'check', kind: 'ok', say: 'The archiver reads the object back and checks it against the rows.' };
      this.rows = this.rows.filter(r => !list.includes(r));
      yield { from: 'archiver', to: 'db', text: 'delete rows', say: `Only now does the shard delete ${entries(seqs)}. last_seq stays ${this.lastSeq}.` };
    }
  }

  /** Marks that wait, then push jobs. */
  *work() {
    yield* this.flush();
    yield* this.push();
  }

  /** What follows by itself after a part was stopped or started. */
  *settle() {
    const woke = this.woke;
    this.woke = false;
    const back = ['ana', 'ben'].filter(u => this.reachable(u) && !this.phones[u].gw && (this.up('gw1') || this.up('gw2')));
    if (back.length) this.elapse(JOB);
    for (const u of back) {
      const p = this.phones[u], usual = u === 'ana' ? 'gw1' : 'gw2';
      p.gw = this.up(usual) ? usual : usual === 'gw1' ? 'gw2' : 'gw1';
      p.beat = this.now + BEAT;
      yield { from: u, to: p.gw, text: 'connect', say: `${NAME[u]}'s phone opens a new connection, to ${GW[p.gw]}, after a short random wait.` };
      if (!this.up('redis')) continue;
      this.conn[u] = { gw: p.gw, at: this.now };
      yield { from: p.gw, to: 'redis', text: NAME[u], say: `The gateway writes the registry entry: ${NAME[u]} is on ${GW[p.gw]}.` };
    }
    for (const u of ['ana', 'ben']) {
      const p = this.phones[u];
      if (!this.connected(u)) continue;
      if (back.includes(u)) yield* this.catchUp(u, 'It has just connected.');
      else if (woke && (p.owed || p.waiting.length)) yield* this.catchUp(u, 'It tries again.', false);
    }
    if (this.up('pusher') && this.jobs.some(j => j.due > this.now)) this.elapse(JOB);
    yield* this.work();
    yield* this.archive();
  }

  // ---- time ----
  *minute() {
    this.elapse(60);
    yield { at: 'ana', say: `One minute passes. It is ${clock(this.now)}. ${this.registry()}` };
    yield* this.work();
  }

  *five() {
    this.elapse(300);
    yield { at: 'ana', say: `Five minutes pass. It is ${clock(this.now)}. ${this.registry()}` };
    yield* this.work();
    for (const u of ['ana', 'ben']) if (this.connected(u)) yield* this.catchUp(u, 'Every 5 minutes, a connected phone checks.');
  }

  *months() {
    yield* this.five();
    this.elapse(121 * DAY);
    const gave = Object.values(this.phones).flatMap(p => p.failed.map(m => m.id));
    yield { at: 'db', say: `Four months pass. It is ${clock(this.now)}.${gave.length ? ` A phone stops repeating a message after a day and marks it as not sent: ${gave.join(', ')}.` : ''}` };
    yield* this.work();
    yield* this.archive();
  }

  registry() {
    if (!this.up('redis')) return 'Redis is stopped.';
    const list = ['ana', 'ben'].filter(u => this.online(u)).map(u => `${NAME[u]} on ${GW[this.conn[u].gw]}`);
    return list.length ? `The registry says: ${list.join(', ')}.` : 'The registry is empty.';
  }

  // ---- only in the story of Step ----
  *leave() {
    if (!this.up('ben')) { yield { at: 'ben', say: 'Ben\'s phone is offline already.' }; return; }
    const [say, kind] = this.benButton();
    yield { at: 'ben', say, kind };
  }

  *back() {
    if (this.up('ben')) { yield { at: 'ben', say: 'Ben\'s phone has not been switched off.' }; return; }
    const [say, kind] = this.benButton();
    yield { at: 'ben', say, kind };
    yield* this.settle();
  }

  *lose() {
    this.once = 'lost';
    yield { at: 'chat', say: 'For the next message something goes wrong: the fast path will lose it.' };
  }
}

const FAULTS = [['', 'Nothing'], ['lost', 'Fast path loses it'], ['answer', 'Answer to Ana is lost'], ['vanish', 'Ben\'s network vanishes']];

class MessagingTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow a story, hop by hop. Or write messages yourself, let time pass, and stop a part to see what still works.';
  World = Messaging;
  cards = [
    ['ana', 'Ana\'s phone', 'writes to Ben', null], ['gw1', 'Gateway 1', 'WebSockets', 'Stop'], ['chat', 'Chat servers', 'stateless', 'Stop'],
    ['ben', 'Ben\'s phone', 'writes to Ana', 'Go offline'], ['gw2', 'Gateway 2', 'WebSockets', 'Stop'], ['redis', 'Redis', 'registry and heads', 'Stop'],
    ['notify', 'Notification service', 'push, from 11.4', 'Stop'], ['pusher', 'Pushers', 'push jobs', 'Stop'], ['db', 'PostgreSQL shard', 'the chat\'s entries', 'Stop'],
    ['objects', 'Object storage', 'old entries', 'Stop'], ['archiver', 'Archiver', 'moves old entries', 'Stop'],
  ];
  links = [['gw1', 'chat'], ['gw2', 'chat'], ['chat', 'redis'], ['gw2', 'redis'], ['chat', 'db'], ['pusher', 'db'], ['pusher', 'notify'], ['notify', 'ben'], ['archiver', 'db'], ['archiver', 'objects']];
  actions = [['write', 'Ana writes'], ['again', 'Ana sends again'], ['reply', 'Ben writes'], ['open', 'Ben opens the chat'], ['history', 'Ben reads old history'], ['minute', 'Wait 1 min'], ['five', 'Wait 5 min'], ['months', '4 months pass']];
  script = ['write', 'open', 'leave', 'write', 'back', 'lose', 'write', 'reply', 'months', 'history'];

  controls() {
    this.time = h('p', { class: 'viz-label' });
    return [...super.controls(), this.choice('What goes wrong', FAULTS, '', v => { this.fault = v; this.apply(); }), this.time];
  }
  setup() { this.world.setFault(this.fault ?? ''); }

  /** A change of the setting acts between stories, never inside one. */
  apply() {
    if (this.story) return;
    const say = this.world.setFault(this.fault ?? '');
    if (say) this.log(say, this.fault === 'vanish' ? 'bad' : 'ok');
    this.render();
    if (say && this.fault !== 'vanish') this.run('settle');
  }

  tick(dt) {
    const hit = super.tick(dt);
    if (hit && !this.story && this.world.fault !== (this.fault ?? '')) this.apply();
    return hit;
  }

  flip(id) {
    if (this.story) return;
    super.flip(id);
    this.run('settle');
  }

  holds(w) {
    const view = u => {
      const p = w.phones[u], mine = [...p.log.values()].filter(r => r.sender === u).map(r => r.seq);
      const last = mine.length ? Math.max(...mine) : 0;
      const notes = [p.have ? `Has 1${p.have > 1 ? `-${p.have}` : ''}` : 'Empty'];
      if (p.waiting.length) notes.push(`${p.waiting.length} with a clock`);
      if (p.failed.length) notes.push(`${p.failed.length} not sent`);
      if (last) notes.push(`own ${last}: ${w.ticks(u, last)}`);
      return notes.join(' · ');
    };
    const on = gw => {
      const list = ['ana', 'ben'].filter(u => w.phones[u].gw === gw).map(u => w.reachable(u) ? NAME[u] : `${NAME[u]} (silent)`);
      return list.join(', ') || 'No phone';
    };
    const conn = Object.entries(w.conn).map(([u, c]) => `${NAME[u]}: ${c.gw}`);
    if (w.head) conn.push(`head ${w.head.seq}`);
    const old = w.archived();
    return {
      ana: view('ana'), ben: w.reachable('ben') ? view('ben') : `No network · has up to ${w.phones.ben.have}`,
      gw1: on('gw1'), gw2: on('gw2'), chat: 'Keep nothing',
      redis: conn.join(' · ') || 'Empty',
      db: `last_seq ${w.lastSeq} · rows ${span(w.rows.map(r => r.seq))}`,
      pusher: w.jobs.length ? `${count(w.jobs.length, 'job')} in the shard` : 'No job',
      notify: count(w.pushes, 'push', 'pushes'),
      objects: old.length ? Entries(old.map(r => r.seq)) : 'Empty',
      archiver: w.old().length ? 'Work is waiting' : 'No old rows',
    };
  }

  render() {
    const w = this.world;
    this.wires = [['ana', w.phones.ana.gw ?? 'gw1'], ['ben', w.phones.ben.gw ?? 'gw2'], ...this.links];
    super.render();
    const { held, btn, node } = this.el.ben;
    if (!w.up('ben')) held.textContent = 'Offline';
    else if (!w.reachable('ben')) node.dataset.state = 'bad';
    btn.textContent = w.up('ben') ? 'Go offline' : 'Go online';
    if (this.time) this.time.textContent = `Time: ${clock(w.now)}`;
  }
}
define('tour-messaging', MessagingTour);
