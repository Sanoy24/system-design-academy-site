// The finished design of chapter 11.1. One link is followed through every part. Times are those of the chapter, not to scale.
import { define } from './base.js';
import { Tour, World } from './tour.js';

const CODES = ['aZ3kP9x', 'Qm81TbR', '7yWcE2k', 'fR0dUj5'];
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** A different code for each n: the factor shares no divisor with 62, so nothing repeats. */
const codeOf = n => CODES[n] ?? Array.from({ length: 7 }, (_, i) => DIGITS[Math.floor((n * 1234567891 + 98765) % 62 ** 7 / 62 ** i) % 62]).join('');
const SERVERS = 6;

/** The design with no drawing. A cached copy is null, 'on' or 'off' (disabled). */
export class Shortener extends World {
  parts = { cdn: 'The CDN', lb: 'The load balancer', redis: 'Redis', app: 'App server', replicas: 'Both replicas', primary: 'The primary', visits: 'The visits database', worker: 'The worker' };
  made = 0;
  link = null;        // the truth in the primary: null, 'on', 'off' or 'expired'
  busyLink = false;   // the CDN may keep the answer
  edge = null;        // the CDN's copy
  memory = null;      // the copy in the app servers' memory
  redis = null;
  late = false;       // Redis has not yet been told that the link is disabled
  servers = SERVERS;
  open = 0;           // visits counted in memory
  batch = null;       // { id, n }: closed, not known to be stored
  batches = 0;
  logged = 0;         // visits known only from the CDN's log
  stored = 0;
  last = '';          // the last answer the browser saw

  get code() { return codeOf(this.made - 1); }

  toggle(id) {
    if (id === 'app') return this.crash();
    const [text, kind] = super.toggle(id);
    const more = {
      cdn: ['Every request enters here, so nothing gets in until DNS sends people straight to the balancer.', ''],
      lb: ['Only answers that the CDN has kept still work.', ''],
      redis: ['Lookups go to the replicas instead.', this.late ? 'The waiting write is repeated: the entry now says "disabled".' : 'It still has its entries.'],
      replicas: ['Lookups can use the primary, but it can no longer confirm a write, because a replica must have it too.', 'They catch up from the primary.'],
      primary: ['No link can be created or disabled. Redirects do not need it.', 'In the real system a replica was promoted.'],
      visits: ['Counts wait in the memory of the app servers.', 'The next flush will send what waits.'],
      worker: ['Nobody notices today. Its jobs run later.', ''],
    }[id][kind === 'bad' ? 0 : 1];
    if (id === 'redis' && kind === 'ok' && this.late) { this.late = false; this.redis = 'off'; }
    return [`${text} ${more}`.trim(), kind];
  }

  crash() {
    if (this.servers === 1) { this.servers = SERVERS; return ['Five new app servers start, with empty memory.', 'ok']; }
    const lost = this.open + (this.batch?.n ?? 0);
    this.servers--;
    this.open = 0;
    this.batch = null;
    this.memory = null;
    return [`One app server crashes. ${lost ? `The ${lost === 1 ? 'visit' : `${lost} visits`} it had not stored ${lost === 1 ? 'is' : 'are'} lost for the count.` : 'It had no unsaved visits.'} The balancer uses the other ${this.servers}.`, 'bad'];
  }

  // ---- shared pieces ----
  /** From the browser to an app server. Returns false if the request died on the way. */
  *enter(text) {
    if (!this.up('cdn')) { this.last = 'No answer'; yield { from: 'browser', to: 'cdn', text, kind: 'bad', say: 'The CDN does not answer. Every request enters through it, so this part must have a way around it.' }; return false; }
    yield { from: 'browser', to: 'cdn', text, say: 'The request reaches the nearest CDN location, which ends the TLS connection close to the visitor.' };
    if (text === 'GET' && this.edge) return 'edge';
    if (!this.up('lb')) { yield { from: 'cdn', to: 'lb', text, kind: 'bad', say: 'The load balancer does not answer. The CDN returns an error.' }; yield* this.reply('cdn', '502', 'bad', 'The browser shows an error page.'); return false; }
    yield { from: 'cdn', to: 'lb', text, say: text === 'GET' ? 'The CDN has no copy of this answer, so it passes the request on.' : 'The CDN never keeps answers to POST or DELETE. It passes the request on.' };
    yield { from: 'lb', to: 'app', text, say: `The balancer picks one of ${this.servers} healthy app servers.` };
    return true;
  }

  *reply(from, status, kind, say) {
    yield { from, to: 'browser', text: status, kind, say };
    this.last = status;
  }

  /** A write in the primary that at least one replica must confirm. Returns true if it is safe. */
  *commit(what) {
    if (!this.up('primary')) { yield { from: 'app', to: 'primary', text: what, kind: 'bad', say: 'The primary does not answer, and only the primary accepts writes.' }; return false; }
    yield { from: 'app', to: 'primary', text: what, say: what === 'INSERT' ? 'The insert goes to the primary. Its primary key would refuse a code that is taken.' : 'The row is marked as disabled. It is not deleted, so its code is never given out again.' };
    if (!this.up('replicas')) { yield { from: 'primary', to: 'replicas', text: 'log', kind: 'bad', say: 'No replica confirms the write. The primary keeps waiting, and the app server gives up.' }; return false; }
    yield { from: 'primary', to: 'replicas', text: 'log', say: 'The change is sent to both replicas. The primary waits until one of them has it on disk.' };
    yield { from: 'primary', to: 'app', text: 'done', kind: 'ok', say: 'Committed. From now on the write survives the loss of the primary.' };
    return true;
  }

  // ---- what the learner can send ----
  *create() {
    if (!(yield* this.enter('POST'))) return;
    yield { at: 'app', say: 'The app server checks the account, its limit and the target, looks at the Idempotency-Key, and draws seven random characters.' };
    if (!(yield* this.commit('INSERT'))) { yield* this.reply('app', '503', 'bad', 'The owner sees "please try again". No link was confirmed, and existing links still work.'); return; }
    this.made++;
    this.link = 'on';
    this.edge = this.memory = this.redis = null;
    this.late = false;
    if (this.up('redis')) {
      yield { from: 'app', to: 'redis', text: 'SET', say: `The new link ${this.code} is written to Redis, so that it works at once, even if a replica is behind.` };
      this.redis = 'on';
    } else yield { from: 'app', to: 'redis', text: 'SET', kind: 'bad', say: 'Redis is down. The app server goes on: the link is safe in the database.' };
    yield* this.reply('app', '201', 'ok', `The owner gets sho.rt/${this.code}.`);
  }

  *visit() {
    if (!this.made) { yield { at: 'browser', say: 'There is no link yet. Create one first.' }; return; }
    const way = yield* this.enter('GET');
    if (!way) return;
    if (way === 'edge') {
      this.logged++;
      yield* this.reply('cdn', '302', 'ok', 'The CDN answers from its copy. Our servers never see this visit, so it is counted later, from the CDN\'s log.');
      if (this.link !== 'on') yield this.stale();
      return;
    }
    let row = this.memory;
    if (row) yield { at: 'app', say: `This server has ${this.code} in its own memory, from less than 10 seconds ago.` };
    else row = yield* this.find();
    if (!row) { yield* this.reply('app', '503', 'bad', 'No copy of the link can be reached. This is the only way a visitor loses a working link: every copy must be gone.'); return; }
    this.memory = row;
    if (row !== 'on') { yield* this.reply('app', '410', '', row === 'off' ? 'The link is disabled: 410 Gone.' : 'The link is over five years old: 410 Gone. The visitor reads that it has ended.'); return; }
    if (this.busyLink) {
      this.logged++;
      this.edge = 'on';
      yield* this.reply('app', '302', 'ok', 'The visitor goes on to the ticket page. The link is busy, so the CDN may keep this answer for 45 seconds, and visits are counted from its log.');
    } else {
      this.open++;
      yield* this.reply('app', '302', 'ok', 'The visitor goes on to the ticket page. The app server adds 1 in memory. Nobody waited for that.');
    }
    if (this.link !== 'on') yield this.stale();
  }

  stale() { return { at: 'browser', kind: 'bad', say: 'The link is disabled, and yet this visit got through: a copy was still in use. The promise is "within a minute", not "at once".' }; }

  /** Redis, then a replica, then the primary. */
  *find() {
    if (this.up('redis')) {
      yield { from: 'app', to: 'redis', text: 'GET', say: this.redis ? 'Not in this server\'s memory. Redis has it.' : 'Not in this server\'s memory, and not in Redis either.' };
      if (this.redis) return this.redis;
    } else yield { from: 'app', to: 'redis', text: 'GET', kind: 'bad', say: 'Redis does not answer within a few milliseconds. The app server stops waiting and asks a replica.' };
    const from = this.up('replicas') ? 'replicas' : 'primary';
    if (from === 'primary') {
      if (!this.up('primary')) { yield { from: 'app', to: 'primary', text: 'SELECT', kind: 'bad', say: 'Neither the replicas nor the primary answer.' }; return null; }
      yield { from: 'app', to: 'primary', text: 'SELECT', say: 'Both replicas are down, so the lookup goes to the primary.' };
    } else yield { from: 'app', to: 'replicas', text: 'SELECT', say: 'One lookup by primary key on a replica.' };
    const row = this.link;
    yield { from, to: 'app', text: 'row', kind: 'ok', say: 'The row comes back.' };
    if (this.up('redis')) {
      yield { from: 'app', to: 'redis', text: 'SET NX', say: 'The app server stores it in Redis for an hour, but only if nothing is there. An old row can then never replace "disabled".' };
      this.redis ??= row;
    }
    return row;
  }

  *disable() {
    if (this.link !== 'on') { yield { at: 'browser', say: 'There is no working link to disable. Create one first.' }; return; }
    if (!(yield* this.enter('DELETE'))) return;
    yield { at: 'app', say: 'The app server checks that the link belongs to this account.' };
    if (!(yield* this.commit('UPDATE'))) { yield* this.reply('app', '503', 'bad', 'The link could not be disabled. The owner is told so, and must try again.'); return; }
    this.link = 'off';
    if (this.up('redis')) {
      yield { from: 'app', to: 'redis', text: 'SET', say: 'The entry in Redis is replaced by "disabled", whatever was there.' };
      this.redis = 'off';
      yield* this.reply('app', '204', 'ok', 'Done. Other servers may still have the old copy for 10 seconds, and the CDN for 45 more.');
    } else {
      this.late = true;
      yield { from: 'app', to: 'redis', text: 'SET', kind: 'bad', say: 'Redis is down. The app server will repeat this write until it succeeds.' };
      yield* this.reply('app', '202', '', 'The owner reads: "disabled, may take up to an hour". Honest, and rare.');
    }
  }

  *flush() {
    if (!this.batch && this.open) { this.batch = { id: `a1-${++this.batches}`, n: this.open }; this.open = 0; }
    if (!this.batch && !this.logged) { yield { at: 'app', say: 'Five seconds are over, and there is nothing to send.' }; return; }
    if (this.batch) {
      const { id, n } = this.batch;
      if (this.up('visits')) {
        yield { from: 'app', to: 'visits', text: `+${n}`, say: `Batch ${id} is closed and sent: ${n} ${n === 1 ? 'visit' : 'visits'}. Its ID and its counts are stored in one transaction.` };
        this.stored += n;
        this.batch = null;
        yield { from: 'visits', to: 'app', text: 'stored', kind: 'ok', say: 'The answer arrives, so the app server forgets the batch.' };
      } else yield { from: 'app', to: 'visits', text: `+${n}`, kind: 'bad', say: `The visits database does not answer. Batch ${id} stays in memory unchanged, and will be sent again with the same ID.` };
    }
    if (this.logged) {
      if (!this.up('worker') || !this.up('visits')) { yield { at: 'worker', kind: 'bad', say: `The CDN's log with ${this.logged} ${this.logged === 1 ? 'visit' : 'visits'} waits. A log file is not lost by waiting.` }; return; }
      yield { from: 'worker', to: 'visits', text: `+${this.logged}`, say: 'Some minutes later the worker reads the CDN\'s log and adds those visits, with the name of the log file as the batch ID.' };
      this.stored += this.logged;
      this.logged = 0;
    }
  }

  *minute() {
    yield { at: 'app', say: 'A minute passes. The copies in the memory of the app servers and in the CDN are too old to use.' };
    this.memory = this.edge = null;
  }

  *hour() {
    yield { at: 'redis', say: 'An hour passes without a visit. The entry in Redis has expired as well. Only the database knows the link now.' };
    this.memory = this.edge = this.redis = null;
  }

  *expire() {
    if (this.link !== 'on' && this.link !== 'off') { yield { at: 'worker', say: 'There is no link to expire. Create one first.' }; return; }
    this.memory = this.edge = this.redis = null;
    if (!this.up('worker') || !this.up('primary')) {
      yield { at: 'worker', kind: 'bad', say: 'Five years pass. The nightly job cannot run. Visitors notice nothing, because app servers compare the expiry time themselves.' };
      this.link = 'expired';
      return;
    }
    yield { from: 'worker', to: 'primary', text: 'clean', say: 'Five years pass. The nightly job removes the target of the expired link and keeps its code.' };
    this.link = 'expired';
    if (this.up('visits')) yield { from: 'worker', to: 'visits', text: 'sum up', say: 'It also adds old daily counts to one total for each link, and drops the old days.' };
  }
}

const SHOW = { on: 'Has the link', off: 'Says: disabled', expired: 'Says: expired' };
class UrlShortenerTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow one request, hop by hop. Or send your own, and stop a part to see what still works.';
  World = Shortener;
  cards = [
    ['browser', 'Browser', 'visitor or owner', null], ['cdn', 'CDN', 'near the visitor', 'Stop'], ['lb', 'Load balancer', 'finds healthy servers', 'Stop'],
    ['redis', 'Redis', 'popular links, 1 h', 'Stop'], ['app', 'App servers', 'memory, 10 s', 'Crash one'], ['visits', 'Visits database', 'visits per day', 'Stop'],
    ['replicas', 'Replicas', '2, links', 'Stop both'], ['primary', 'Primary', 'links, all writes', 'Stop'], ['worker', 'Worker', 'nightly jobs, logs', 'Stop'],
  ];
  wires = [['browser', 'cdn'], ['cdn', 'lb'], ['lb', 'app'], ['app', 'redis'], ['app', 'visits'], ['app', 'replicas'], ['app', 'primary'], ['primary', 'replicas'], ['worker', 'primary'], ['worker', 'visits']];
  actions = [['create', 'New link'], ['visit', 'Visit'], ['disable', 'Disable'], ['flush', 'Send counts'], ['minute', 'Wait a minute'], ['hour', 'Wait an hour'], ['expire', 'Wait 5 years']];
  script = ['create', 'visit', 'visit', 'flush', 'hour', 'visit', 'disable', 'visit', 'minute', 'visit', 'flush', 'create', 'visit', 'expire', 'visit'];

  controls() {
    return [...super.controls(), this.choice('The link is', [[false, 'Quiet'], [true, 'Busy']], false, v => { this.busyLink = v; this.setup(); this.render(); })];
  }
  setup() {
    this.world.busyLink = !!this.busyLink;
    if (!this.busyLink) this.world.edge = null;
  }
  holds(w) {
    const waiting = w.open + (w.batch?.n ?? 0);
    return {
      browser: w.last ? `Last: ${w.last}` : 'Nothing yet',
      cdn: w.edge ? 'Keeps the answer' : 'Passes it on',
      lb: `${w.servers} healthy`,
      redis: SHOW[w.redis] ?? 'Empty',
      app: `${w.memory ? SHOW[w.memory] : 'No copy'}, +${waiting}`,
      visits: `${w.stored} stored`,
      replicas: w.link ? SHOW[w.link] : 'Empty',
      primary: w.link ? SHOW[w.link] : 'Empty',
      worker: w.logged ? `Log: ${w.logged}` : 'Waiting',
    };
  }
}
define('tour-url-shortener', UrlShortenerTour);
