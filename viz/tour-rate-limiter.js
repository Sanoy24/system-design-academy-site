// The finished design of chapter 11.3. One customer's requests are followed through every part. Times are those of the chapter, not to scale.
import { define } from './base.js';
import { Tour, World } from './tour.js';

const AHEAD = 3;   // tokens in a lease for a hot customer
const other = id => id === 'shard' ? 'replica' : 'shard';
const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The design with no drawing. The customer's bucket gets one token back each second. */
export class Limiter extends World {
  parts = { limiter: 'The limiter servers', shard: 'Redis 1', replica: 'Redis 2', rules: 'The rules service', db: 'The rules database' };
  hot = false;
  used = 0;             // tokens missing from the bucket in the current primary
  primary = 'shard';
  refused = false;      // the limiter servers remember a "no"
  lease = 0;            // tokens held in the limiter servers' memory
  share = 1;            // the limiter servers' own bucket, for when Redis is away
  local = 1;            // the library's own bucket, for when the limiter is away
  open = false;         // the library's circuit breaker
  probing = false;      // it was open, and the next check is a trial
  loaded = true;        // the rules service has read the rules
  version = 1;          // the newest rule in the database
  trial = null;         // { cap, bad }: a rule at 5% of the customers
  allCap = 5;           // the newest rule that is meant for everybody
  known = 1;            // the version that the limiter servers have
  cap = 5;              // the limit they apply to our customer
  done = 0;             // requests that reached the API's work
  last = '';

  get free() { return Math.max(0, this.cap - this.used); }

  toggle(id) {
    const [text, kind] = super.toggle(id);
    return [`${text} ${kind === 'bad' ? this.stopped(id) : this.started(id)}`.trim(), kind];
  }

  stopped(id) {
    if (id === 'limiter') {
      const { lease } = this;
      this.lease = 0; this.refused = false; this.share = 1;
      return `All 27 of them, which should never happen. ${lease ? `${many(lease, 'leased token')} ${lease === 1 ? 'is' : 'are'} lost with their memory. ` : ''}The library in each API server must now decide.`;
    }
    if (id === this.primary) return 'The counts in its memory are gone. Until a failover, the limiter servers use a small share of their own.';
    if (id === 'shard' || id === 'replica') return 'It is the spare, so nobody notices. But a failover has nobody to promote now.';
    if (id === 'rules') return 'Limits go on as they are. Only a change of a rule must wait.';
    return 'Rules cannot be changed. The limiter servers have theirs in memory and do not need it.';
  }

  started(id) {
    if (id === 'limiter') {
      const news = this.up('rules') && this.loaded;
      if (news) this.take();
      return `They start with empty memory, and with ${news ? 'the newest rules' : 'the rules from their own disk'}.${this.open ? ' The library tries them again after its second is over.' : ''}`;
    }
    if (id === this.primary) { this.used = 0; return 'It keeps nothing on disk, so it starts empty, and an empty Redis means a full bucket for everybody.'; }
    if (id === 'shard' || id === 'replica') return 'It is the spare of the other one, with no counters in it.';
    if (id === 'rules') {
      this.loaded = this.up('db');
      return this.loaded ? 'It has read the rules from the database.' : 'But the database is stopped, so it has no rules to give out yet.';
    }
    this.loaded = true;
    return 'Nothing was lost: every version of every rule is on its disk.';
  }

  /** Some seconds go by: buckets fill up, and what was remembered for a moment is forgotten. */
  pass(seconds) {
    this.used = Math.max(0, this.used - seconds);
    this.refused = false;
    this.lease = 0;
    this.share = this.local = 1;
    this.probing ||= this.open;
    this.open = false;
  }

  /** The limiter servers take over the newest rules. */
  take() {
    if (this.cap !== this.allCap) this.refused = false;   // a "no" under the old rule means nothing now
    this.known = this.version;
    this.cap = this.allCap;
    this.used = Math.min(this.used, this.cap + 1);   // at most one second of debt, as in the script
  }

  // ---- what the learner can send ----
  *request() { yield* this.send(1); }
  *burst() { yield* this.send(8); }

  *send(n) {
    yield { from: 'customer', to: 'api', text: n > 1 ? `${n} requests` : 'request', say: n > 1 ? 'Eight requests arrive in the same moment, at several API servers.' : 'A request arrives at one of the API servers. Before it does any work, our library is called.' };
    const yes = yield* this.decide(n), no = n - yes;
    if (yes) {
      yield { from: 'api', to: 'work', text: n > 1 ? `${yes}` : 'go', kind: 'ok', say: `${n > 1 ? `${yes} of ${n} go on` : 'The request goes on'} to the API's own work.` };
      this.done += yes;
    }
    this.last = n === 1 ? (yes ? '200' : '429') : [yes && `${yes} x 200`, no && `${no} x 429`].filter(Boolean).join(', ');
    yield { from: 'api', to: 'customer', text: n === 1 ? this.last : no ? (yes ? '200, 429' : '429') : '200', kind: yes ? 'ok' : 'bad', say: no ? `${n > 1 ? `${no} of ${n} get` : 'The customer gets'} 429 Too Many Requests, with Retry-After: 1. No work was done for ${no > 1 ? 'them' : 'it'}.` : n > 1 ? 'All eight are answered.' : 'The customer gets the answer.' };
  }

  /** How many of n requests may pass. */
  *decide(n) {
    if (this.open) {
      yield { at: 'api', say: 'The breaker is open, so the library does not even ask. Nobody waits for a limiter that is away.' };
      return yield* this.alone(n);
    }
    if (!this.up('limiter')) {
      yield { from: 'api', to: 'limiter', text: 'check', kind: 'bad', say: 'No answer within 10 ms. The library stops waiting. It does not ask twice.' };
      this.open = true;
      yield { at: 'api', kind: 'bad', say: this.probing ? 'The trial has failed, so the breaker opens for another second.' : 'With the checks of other customers, five in a row have now failed. The breaker opens for a second.' };
      return yield* this.alone(n);
    }
    yield { from: 'api', to: 'limiter', text: n > 1 ? `${n} checks` : 'check', say: 'The library asks a limiter server in its own zone.' };
    this.probing = false;
    const yes = yield* this.count(n);
    yield { from: 'limiter', to: 'api', text: yes === n ? 'yes' : yes ? `${yes} yes, ${n - yes} no` : 'no', kind: yes ? 'ok' : 'bad', say: yes === n ? 'Allowed.' : `${yes ? `${yes} allowed, ${n - yes} refused` : 'Refused'}. A refusal is a normal answer of the limiter: 200 with "allowed": false.` };
    return yes;
  }

  /** The library decides with its own small bucket. */
  *alone(n) {
    const yes = Math.min(n, this.local);
    this.local -= yes;
    yield { at: 'api', kind: yes ? '' : 'bad', say: yes ? `The rule says "on failure: local". The library's own small bucket lets ${yes === n ? 'the request' : 'one'} pass.` : 'The library\'s own small bucket is empty as well, so it refuses.' };
    return yes;
  }

  *count(n) {
    if (this.refused) {
      yield { at: 'limiter', say: 'This customer was refused less than a second ago, and Redis said how long that lasts. The answer comes from memory.' };
      return 0;
    }
    let yes = 0;
    if (this.lease) {
      yes = Math.min(n, this.lease);
      yield { at: 'limiter', say: `The limiter servers hold ${many(this.lease, 'token')} for this hot customer. ${yes === n ? 'No question to Redis is needed.' : `That covers ${yes} of ${n}.`}` };
      this.lease -= yes;
      if (yes === n) return yes;
    }
    const p = this.primary;
    if (!this.up(p)) {
      yield { from: 'limiter', to: p, text: 'take', kind: 'bad', say: 'Redis does not answer within 3 ms. The limiter server decides with its own share of the limit.' };
      const own = Math.min(n - yes, this.share);
      this.share -= own;
      yield { at: 'limiter', kind: own ? '' : 'bad', say: own ? `Its share is small: ${own} may pass until the next second.` : 'Its share for this second is used up.' };
      return yes + own;
    }
    const need = n - yes, want = this.hot ? Math.max(need, AHEAD) : need, got = Math.min(want, this.free);
    yield { from: 'limiter', to: p, text: `take ${want}`, say: this.hot && want > need ? `A hot customer: the limiter server takes ${want} tokens at once, a lease for the next 100 ms.` : need > 1 && !this.hot ? 'Each check runs the script once. Redis runs them one after another, so two can never take the same token.' : 'One script reads the time, looks at the bucket and takes the token. Nothing can come between.' };
    this.used += got;
    yes += Math.min(need, got);
    this.lease = Math.max(0, got - need);
    if (yes < n) this.refused = true;
    yield { from: p, to: 'limiter', text: got ? `${got}` : 'wait 1 s', kind: got ? 'ok' : 'bad', say: got ? `${many(got, 'token')} taken, ${this.free} left.${yes < n ? ' The rest is refused, and the limiter server remembers that for a second.' : ''}` : 'The bucket is empty. The answer says how long, and the limiter server remembers it.' };
    return yes;
  }

  *second() {
    const { lease, open } = this;
    yield { at: 'limiter', say: 'A second passes. A bucket that is not full gets one token back, and what was remembered as refused is forgotten.' };
    this.pass(1);
    if (lease) yield { at: 'limiter', say: `The lease was only good for 100 ms. ${many(lease, 'unused token')} ${lease === 1 ? 'is' : 'are'} thrown away, never spent later.` };
    if (open) yield { at: 'api', say: 'The breaker has been open for a second. The next check is a trial.' };
  }

  *failover() {
    const p = this.primary, q = other(p);
    if (this.up(p)) { yield { at: p, say: 'This primary is healthy, so there is nothing to take over.' }; return; }
    if (!this.up(q)) { yield { at: q, kind: 'bad', say: 'The spare is stopped as well. Nobody can take over, and the limiter servers go on with their own share.' }; return; }
    yield { at: q, say: 'Seven seconds without the primary. The other shards vote, and the spare becomes the primary.' };
    this.primary = q;
    this.used = 0;
    this.pass(7);
    yield { at: q, say: 'It has no counters, because we do not copy them. Every bucket on this shard is full again: each customer may get one capacity extra, once.' };
  }

  *change() { yield* this.publish(this.allCap === 5 ? 10 : 5, false); }
  *mistake() { yield* this.publish(1, true); }

  *publish(cap, bad) {
    const text = `limit ${cap}`;
    if (!this.up('rules')) { yield { from: 'owner', to: 'rules', text, kind: 'bad', say: 'The rules service does not answer. The owner sees an error, and the old rule stays.' }; return; }
    yield { from: 'owner', to: 'rules', text, say: bad ? 'Somebody types 1 by mistake. The service warns that far more would be refused than in the last hour, and they confirm anyway.' : `The owner changes the limit to ${cap}. The service checks the numbers and compares with the last hour.` };
    if (this.trial) { yield { from: 'rules', to: 'owner', text: '409', kind: 'bad', say: 'Refused: an earlier change of this rule is still being tried on 5% of the customers.' }; return; }
    if (!(yield* this.store())) { yield { from: 'rules', to: 'owner', text: '503', kind: 'bad', say: 'The change was not stored, and the owner is told so.' }; return; }
    this.trial = { cap, bad };
    yield { from: 'rules', to: 'owner', text: '202', kind: 'ok', say: `Accepted as version ${this.version}, at first for 5% of the customers. Ours is not one of them.` };
    yield* this.five();
  }

  *store() {
    if (!this.up('db')) { yield { from: 'rules', to: 'db', text: 'INSERT', kind: 'bad', say: 'The rules database does not answer.' }; return false; }
    yield { from: 'rules', to: 'db', text: 'INSERT', say: 'A new row with the next version number. Old rows are never changed.' };
    this.version++;
    return true;
  }

  /** The limiter servers ask for news. Returns true if they now have the newest version. */
  *ask() {
    if (!this.up('limiter')) { yield { at: 'limiter', kind: 'bad', say: 'The limiter servers are stopped, so nobody asks for new rules.' }; return false; }
    if (!this.up('rules')) { yield { from: 'limiter', to: 'rules', text: `after ${this.known}?`, kind: 'bad', say: 'The rules service does not answer. The limiter servers keep the rules that they have.' }; return false; }
    if (!this.loaded) { yield { from: 'rules', to: 'limiter', text: '503', kind: 'bad', say: 'The rules service started without its database and has no rules yet. The limiter servers keep the rules that they have.' }; return false; }
    yield { from: 'limiter', to: 'rules', text: `after ${this.known}?`, say: `Every 5 seconds each limiter server asks: "is there anything after version ${this.known}?"` };
    const news = this.version > this.known;
    yield { from: 'rules', to: 'limiter', text: news ? `v${this.version}` : 'nothing', kind: 'ok', say: news ? `Version ${this.version}. A server that was away would get everything it missed in the same way.` : 'Nothing new.' };
    this.take();
    return true;
  }

  *five() {
    yield { at: 'limiter', say: 'Five seconds pass. Buckets fill up, one token a second.' };
    this.pass(5);
    if (!(yield* this.ask())) return;
    if (!this.trial) return;
    const { cap, bad } = this.trial;
    this.pass(20);
    yield { at: 'rules', kind: bad ? 'bad' : '', say: bad ? 'After 20 seconds: in the 5% nearly every request is refused, and elsewhere almost none. The change is withdrawn.' : 'After 20 seconds: in the 5% no more is refused than elsewhere. The change goes to everybody.' };
    if (!(yield* this.store())) { yield { at: 'rules', kind: 'bad', say: 'The next step cannot be stored, so the change stays at 5% and is tried again later.' }; return; }
    this.trial = null;
    if (!bad) this.allCap = cap;
    yield* this.ask();
  }
}

class RateLimiterTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow one request, hop by hop. Or send your own, and stop a part to see what still works. On this map the limit is 5 at once and one more each second.';
  World = Limiter;
  cards = [
    ['customer', 'Customer', 'one of 2 million', null], ['api', 'API server', 'with our library', null], ['work', 'The API\'s work', 'what we protect', null],
    ['shard', 'Redis 1', 'one of 12 shards', 'Stop'], ['limiter', 'Limiter servers', '27, in 3 zones', 'Stop all'], ['replica', 'Redis 2', 'its partner', 'Stop'],
    ['db', 'Rules database', 'every version', 'Stop'], ['rules', 'Rules service', 'checks, publishes', 'Stop'], ['owner', 'API team', 'owns the limit', null],
  ];
  wires = [['customer', 'api'], ['api', 'work'], ['api', 'limiter'], ['limiter', 'shard'], ['limiter', 'replica'], ['limiter', 'rules'], ['rules', 'db'], ['owner', 'rules']];
  actions = [['request', 'Request'], ['burst', '8 requests'], ['second', 'Wait a second'], ['failover', 'Fail over'], ['change', 'Change the limit'], ['mistake', 'Bad rule'], ['five', 'Wait 5 seconds']];
  script = ['request', 'burst', 'request', 'second', 'request', 'change', 'burst', 'second', 'mistake', 'request'];

  controls() {
    return [...super.controls(), this.choice('The customer is', [[false, 'Quiet'], [true, 'Hot']], false, v => { this.hotOne = v; this.setup(); this.render(); })];
  }
  setup() {
    this.world.hot = !!this.hotOne;
    if (!this.hotOne) this.world.lease = 0;
  }
  holds(w) {
    const redis = id => w.primary === id ? `${w.free} of ${w.cap} left` : 'Spare, empty';
    return {
      customer: w.last ? `Last: ${w.last}` : 'Nothing yet',
      api: w.open ? 'Breaker open' : 'Asks the limiter',
      work: `${w.done} done`,
      shard: redis('shard'), replica: redis('replica'),
      limiter: w.refused ? 'Remembers a "no"' : w.lease ? `Lease: ${w.lease}` : `Rules v${w.known}`,
      db: `Version ${w.version}`,
      rules: w.trial ? `v${w.version} at 5%` : `v${w.version} for all`,
      owner: `Limit: ${w.allCap}`,
    };
  }
}
define('tour-rate-limiter', RateLimiterTour);
