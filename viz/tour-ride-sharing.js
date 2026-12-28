// The finished design of chapter 11.10. Ana and Ben ask for cars, Dana, Emre and Finn drive. Time is kept in seconds.
import { define } from './base.js';
import { Tour, World } from './tour.js';

const REPORT = 4, FRESH = 15, OFFER = 10, PATIENCE = 120;
const NAMES = { dana: 'Dana', emre: 'Emre', finn: 'Finn' };
const FAR = { Ana: { dana: 2, emre: 3, finn: 6 }, Ben: { dana: 1, emre: 9, finn: 7 } };       // minutes on the road
const AIR = { Ana: { dana: 1, emre: 2, finn: 1.5 }, Ben: { dana: 1, emre: 4, finn: 3 } };     // as a bird flies
const LIVE = ['searching', 'offered', 'coming'];
const and = list => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;

/** All ways to give each rider at most one car: the most riders first, then the smallest sum. */
function together(riders, able, time) {
  let best = { pairs: [], sum: 0 };
  const go = (i, used, pairs, sum) => {
    if (i === riders.length) {
      if (pairs.length > best.pairs.length || pairs.length === best.pairs.length && sum < best.sum) best = { pairs, sum };
      return;
    }
    go(i + 1, used, pairs, sum);
    for (const d of able(riders[i])) if (!used.includes(d)) go(i + 1, [...used, d], [...pairs, [riders[i], d]], sum + time(riders[i], d));
  };
  go(0, [], [], 0);
  return best.pairs;
}

function inTurn(riders, able, time) {
  const used = [], pairs = [];
  for (const t of riders) {
    const d = able(t).filter(x => !used.includes(x)).sort((a, b) => time(t, a) - time(t, b))[0];
    if (d) { used.push(d); pairs.push([t, d]); }
  }
  return pairs;
}

/**
 * The design with no drawing. `trips` is the truth in PostgreSQL, `list` the free drivers in Redis with the time of their position.
 * `phones` is what each driver's phone believes: { offer: [trip, number] or null, trip }.
 */
export class RideSharing extends World {
  parts = { api: 'The API servers', db: 'PostgreSQL', gateways: 'The gateways', matcher: 'The matcher', log: 'The log', list: 'Redis', routes: 'The route servers' };
  fault = '';                       // '', 'silent', 'reply' or 'two'
  rule = 'together';                // or 'turn'
  now = 0;
  trips = [];                       // { id, rider, state, driver, no, at, refused }
  list = new Map(Object.keys(NAMES).map(d => [d, 0]));
  phones = Object.fromEntries(Object.keys(NAMES).map(d => [d, { offer: null, trip: 0 }]));
  trail = 0;

  live(rider) { return this.trips.find(t => t.rider === rider && LIVE.includes(t.state)); }
  trip(id) { return this.trips.find(t => t.id === id); }
  searching() { return this.trips.filter(t => t.state === 'searching'); }
  /** The rule of the unique index: one trip for each driver. */
  taken(d) { return this.trips.some(t => t.driver === d && ['offered', 'coming'].includes(t.state)); }
  isFree(d) { return !this.phones[d].trip && !this.phones[d].offer; }

  /** Time goes by. Phones report every four seconds, whatever else happens. */
  pass(seconds) {
    this.now += seconds;
    if (!this.up('gateways') || !this.up('list')) return;
    for (const d of Object.keys(NAMES)) if (this.isFree(d)) this.list.set(d, this.now);
  }

  toggle(id) {
    const [text, kind] = super.toggle(id), off = kind === 'bad';
    if (id === 'list' && off) this.list.clear();
    const about = {
      api: ['Riders can ask again.', 'Nobody can ask for a car. Cars that are on their way go on.'],
      db: ['The truth can be read and changed again.', 'No trip can begin or change. Cars that are on their way go on.'],
      gateways: ['The phones connect again and report.', 'No position arrives and no offer goes out. The list gets old.'],
      matcher: ['It makes a round every two seconds.', 'Requests are stored, and they wait.'],
      log: ['The phones send what they kept.', 'Rides go on. The phones keep their trails for later.'],
      list: ['It is empty. After four seconds every free driver is in it again.', 'The list of free drivers is gone. No trip is lost, since none is in it.'],
      routes: ['Minutes on real roads are back.', 'The matcher must guess the minutes from the distance.'],
    }[id][off ? 1 : 0];
    return [`${text} ${about}`, kind];
  }

  // ---- the riders ----
  *ana() { yield* this.ask(['Ana']); }
  *both() { yield* this.ask(['Ana', 'Ben']); }

  *ask(riders) {
    this.pass(60);
    for (const rider of riders) {
      if (!this.up('api')) { yield { from: 'riders', to: 'api', text: 'POST', kind: 'bad', say: `No API server answers ${rider}. The app tries again with the same key.` }; continue; }
      yield { from: 'riders', to: 'api', text: `${rider}: car`, say: `${rider} accepts the price and asks for a car. The app sends a key of its own, so a repeat makes no second trip.` };
      if (!this.up('db')) {
        yield { from: 'api', to: 'db', text: 'INSERT', kind: 'bad', say: 'The database does not answer.' };
        yield { from: 'api', to: 'riders', text: '503', kind: 'bad', say: `503 for ${rider}. Nothing is stored, and nobody waits for a car that does not come.` };
        continue;
      }
      const old = this.live(rider);
      if (old) {
        yield { from: 'api', to: 'db', text: 'INSERT', kind: 'bad', say: `Refused by the index: ${rider} has trip ${old.id} already.` };
        yield { from: 'api', to: 'riders', text: '409', kind: 'bad', say: `409. The app shows ${rider}'s trip ${old.id}.` };
        continue;
      }
      const t = { id: this.trips.length + 1, rider, state: 'searching', driver: null, no: 0, at: this.now, refused: [] };
      this.trips.push(t);
      yield { from: 'api', to: 'db', text: `trip ${t.id}`, say: `Trip ${t.id} is stored: ${rider}, "searching".` };
      yield { from: 'api', to: 'riders', text: '202', say: `202 for ${rider}: we are looking for a car.` };
    }
    yield* this.match();
  }

  *cancel() {
    this.pass(4);
    const t = this.live('Ana');
    if (!t) { yield { at: 'riders', say: 'Ana has no trip to cancel.' }; return; }
    if (!this.up('api')) { yield { from: 'riders', to: 'api', text: 'DELETE', kind: 'bad', say: `No API server answers. Trip ${t.id} goes on, and the app tries again.` }; return; }
    yield { from: 'riders', to: 'api', text: 'DELETE', say: `Ana cancels trip ${t.id}.` };
    if (!this.up('db')) { yield { from: 'api', to: 'db', text: 'cancel', kind: 'bad', say: 'The database does not answer.' }; yield { from: 'api', to: 'riders', text: '503', kind: 'bad', say: `503. Trip ${t.id} goes on.` }; return; }
    const d = t.driver;
    t.state = 'cancelled';
    yield { from: 'api', to: 'db', text: 'cancelled', say: `The row of trip ${t.id} says "cancelled". It returns who has to be told: ${d ? NAMES[d] : 'nobody'}.` };
    yield { from: 'api', to: 'riders', text: '200', kind: 'ok', say: 'Ana sees that the trip is cancelled.' };
    if (!d) return;
    if (!this.up('gateways')) { yield { from: 'api', to: 'gateways', text: 'tell', kind: 'bad', say: `No gateway answers, so ${NAMES[d]} drives on for now. The phone asks for the state of its trip as soon as it is connected again.` }; return; }
    yield { from: 'api', to: 'gateways', text: `to ${NAMES[d]}`, say: `"Trip ${t.id} is over" goes to the gateway that has ${NAMES[d]}'s phone.` };
    this.phones[d] = { offer: null, trip: 0 };
    yield { from: 'gateways', to: 'drivers', text: 'cancelled', kind: 'ok', say: `${NAMES[d]} is free again, and in the list after the next position.` };
    this.pass(REPORT);
    yield* this.match();
  }

  // ---- the drivers ----
  /** Four seconds of positions. */
  *report() {
    this.now += REPORT;
    if (!this.up('gateways')) { yield { from: 'drivers', to: 'gateways', text: 'positions', kind: 'bad', say: 'No gateway answers. The phones of drivers with a rider keep their positions and send them later.' }; return; }
    yield* this.sync();
    const free = Object.keys(NAMES).filter(d => this.isFree(d)), busy = Object.keys(NAMES).filter(d => this.phones[d].trip);
    yield { from: 'drivers', to: 'gateways', text: 'positions', say: 'Four seconds are over. Each phone sends its place.' };
    if (free.length && this.up('list')) {
      free.forEach(d => this.list.set(d, this.now));
      yield { from: 'gateways', to: 'list', text: 'free', say: `${and(free.map(d => NAMES[d]))}: free, so the place goes into the list. The one before is overwritten.` };
    } else if (free.length) yield { from: 'gateways', to: 'list', text: 'free', kind: 'bad', say: 'Redis does not answer. These places are lost, and in four seconds there are new ones.' };
    if (!busy.length) { yield* this.match(); return; }
    const names = and(busy.map(d => NAMES[d]));
    yield { from: 'gateways', to: 'riders', text: 'place', say: `${names}: on a trip, so the place goes to the rider's phone. If it is lost, the next one comes in four seconds.` };
    if (this.up('log')) { this.trail += busy.length; yield { from: 'gateways', to: 'log', text: 'trail', kind: 'ok', say: `The same place goes into the log. This one is kept: it shows later which way ${names} drove.` }; }
    else yield { from: 'gateways', to: 'log', text: 'trail', kind: 'bad', say: 'The log does not answer. The phones keep this part of the trail and send it later.' };
    yield* this.match();
  }

  /** A phone that missed a message asks what is true. */
  *sync() {
    for (const [d, p] of Object.entries(this.phones)) {
      const t = this.trip(p.trip);
      if (!t || t.state === 'coming' && t.driver === d || !this.up('api') || !this.up('db')) continue;
      yield { from: 'gateways', to: 'api', text: `trip ${t.id}?`, say: `${NAMES[d]}'s phone asks for the state of trip ${t.id}, since it was not connected.` };
      p.trip = 0;
      yield { from: 'gateways', to: 'drivers', text: t.state, kind: 'bad', say: `Trip ${t.id} is ${t.state}. Only now ${NAMES[d]} knows and is free.` };
    }
  }

  *arrive() {
    this.pass(600);
    if (this.up('gateways')) yield* this.sync();
    const busy = Object.entries(this.phones).filter(([, p]) => p.trip);
    if (!busy.length) { yield { at: 'drivers', say: 'No car is on a trip.' }; return; }
    for (const [d, p] of busy) {
      const t = this.trip(p.trip);
      if (!this.up('gateways')) { yield { from: 'drivers', to: 'gateways', text: 'done', kind: 'bad', say: `${NAMES[d]} has brought ${t.rider} home. No gateway answers, so the phone keeps "done" and repeats it.` }; continue; }
      yield { from: 'drivers', to: 'gateways', text: 'done', say: `${NAMES[d]} has brought ${t.rider} home.` };
      if (!this.up('api') || !this.up('db')) { yield { from: 'gateways', to: 'api', text: 'done', kind: 'bad', say: `"Done" cannot be stored. The phone repeats it, and ${NAMES[d]} stays on trip ${t.id} until then.` }; continue; }
      yield { from: 'gateways', to: 'api', text: 'done', say: `The gateway passes on "trip ${t.id} is done".` };
      t.state = 'done';
      p.trip = 0;
      yield { from: 'api', to: 'db', text: 'done', kind: 'ok', say: `Trip ${t.id} is done. The index lets ${NAMES[d]} have a new one.` };
    }
    this.pass(REPORT);
    yield* this.match();
  }

  // ---- the matcher ----
  *match() {
    for (let round = 0; round < 8 && this.searching().length; round++) {
      const waiting = this.searching(), riders = and(waiting.map(t => t.rider)), one = waiting.length === 1;
      if (!this.up('matcher')) { yield { at: 'db', kind: 'bad', say: `No matcher is running. ${riders} ${one ? 'waits' : 'wait'}, and the rows are safe.` }; return; }
      if (!this.up('db')) { yield { from: 'matcher', to: 'db', text: 'who waits?', kind: 'bad', say: 'The matcher cannot reach the database, so it offers nothing to anybody.' }; return; }
      const late = waiting.filter(t => this.now - t.at > PATIENCE);
      if (late.length) {
        late.forEach(t => { t.state = 'nobody'; });
        yield { from: 'matcher', to: 'db', text: 'nobody', kind: 'bad', say: `${and(late.map(t => t.rider))} ${late.length === 1 ? 'has' : 'have'} waited for over two minutes. The trip ends with "nobody found", and the app says so.` };
        continue;
      }
      yield { from: 'db', to: 'matcher', text: riders, say: `A round begins. ${riders} ${one ? 'is' : 'are'} searching.` };
      if (!this.up('list')) { yield { from: 'matcher', to: 'list', text: 'near?', kind: 'bad', say: 'Redis does not answer. The matcher tries again in the next round.' }; return; }
      const fresh = [...this.list].filter(([, at]) => this.now - at <= FRESH).map(([d]) => d);
      const able = t => fresh.filter(d => !t.refused.includes(d)), found = fresh.filter(d => waiting.some(t => !t.refused.includes(d)));
      yield { from: 'list', to: 'matcher', text: `${found.length} near`, say: found.length ? `Near them and free, by the list: ${and(found.map(d => NAMES[d]))}.` : this.list.size > fresh.length ? 'All positions in the list are older than 15 seconds. The matcher trusts none of them.' : 'The list has no free driver for them.' };
      if (!found.length) { yield { at: 'matcher', kind: 'bad', say: `${riders} ${one ? 'has' : 'have'} to wait. The next round comes in two seconds.` }; return; }
      const roads = this.up('routes'), time = (t, d) => (roads ? FAR : AIR)[t.rider][d];
      yield roads ? { from: 'routes', to: 'matcher', text: 'minutes', say: `Minutes on the road: ${waiting.map(t => `${t.rider}: ${able(t).map(d => `${NAMES[d]} ${FAR[t.rider][d]}`).join(', ') || 'nobody'}`).join('. ')}.` }
        : { from: 'matcher', to: 'routes', text: 'minutes?', kind: 'bad', say: 'The route servers do not answer. The matcher takes the distance through the air and guesses.' };
      const pairs = (this.rule === 'together' ? together : inTurn)(waiting, able, time);
      const sum = pairs.reduce((n, [t, d]) => n + FAR[t.rider][d], 0);
      yield { at: 'matcher', say: `${this.rule === 'together' ? 'All together' : 'In turn'}: ${and(pairs.map(([t, d]) => `${NAMES[d]} to ${t.rider}`))}. That is ${sum} minutes on real roads${pairs.length > 1 ? ' in all' : ''}.` };
      const old = new Map(waiting.map(t => [t.id, t.no])), sent = [];
      for (const [t, d] of pairs) {
        if (this.taken(d)) { this.list.delete(d); yield { from: 'matcher', to: 'db', text: 'offer', kind: 'bad', say: `The index refuses it: ${NAMES[d]} has a trip. The list was wrong, and no harm is done.` }; continue; }
        Object.assign(t, { state: 'offered', driver: d, no: t.no + 1 });
        this.list.delete(d);
        sent.push(t);
        yield { from: 'matcher', to: 'db', text: `offer ${t.id}`, say: `Trip ${t.id} is "offered" to ${NAMES[d]}, for 10 seconds. ${NAMES[d]} leaves the list.` };
        if (this.fault !== 'two' || sent.length > 1) continue;
        const other = waiting.find(x => x.state === 'searching');
        yield { from: 'matcher', to: 'db', text: 'offer', kind: 'bad', say: other ? `A second matcher made a round with the same list, and wants ${NAMES[d]} for ${other.rider}. The index refuses it: one trip for each driver.` : `A second matcher made the same round and wants to offer trip ${t.id}, too. It saw number ${old.get(t.id)}, and the row has ${t.no}. Nothing is changed.` };
      }
      for (const t of sent) yield* this.deliver(t);
    }
  }

  /** The offer travels to the phone, and the answer back. */
  *deliver(t) {
    const d = t.driver, name = NAMES[d], phone = this.phones[d];
    if (!this.up('gateways')) { yield { from: 'matcher', to: 'gateways', text: 'offer', kind: 'bad', say: `No gateway answers. ${name} never sees the offer.` }; yield* this.lapse(t); return; }
    yield { from: 'matcher', to: 'gateways', text: `to ${name}`, say: `The offer goes to the gateway that has ${name}'s phone.` };
    phone.offer = [t.id, t.no];
    yield { from: 'gateways', to: 'drivers', text: `trip ${t.id}?`, say: `${name}'s phone rings: ${t.rider}, ${FAR[t.rider][d]} min away. It counts down from 8 seconds.` };
    if (this.fault === 'silent' && d === 'dana') { phone.offer = null; yield* this.lapse(t); return; }
    yield { from: 'drivers', to: 'gateways', text: 'yes', say: `${name} says yes.` };
    if (!this.up('api')) { yield { from: 'gateways', to: 'api', text: 'yes', kind: 'bad', say: `No API server takes the answer. ${name}'s phone repeats it until the 10 seconds are over.` }; phone.offer = null; yield* this.lapse(t); return; }
    yield { from: 'gateways', to: 'api', text: 'yes', say: `The gateway passes on: ${name}, trip ${t.id}, offer ${t.no}, yes.` };
    t.state = 'coming';
    yield { from: 'api', to: 'db', text: 'coming', say: `The row is still offered to ${name}, with number ${t.no}, and in time. It becomes "coming". This is the moment that counts.` };
    if (this.fault === 'reply' && d === 'dana') {
      yield { from: 'gateways', to: 'drivers', text: 'yours', kind: 'bad', say: `The reply is lost. ${name} does not know if the trip is theirs.` };
      yield { from: 'drivers', to: 'gateways', text: 'yes', say: 'The phone sends the same answer again.' };
      yield { from: 'gateways', to: 'api', text: 'yes', say: `The row says: coming, ${name}, number ${t.no}. So the answer is the same as before.` };
    }
    phone.offer = null;
    phone.trip = t.id;
    yield { from: 'gateways', to: 'drivers', text: 'yours', kind: 'ok', say: `"It is yours." ${name} drives to ${t.rider}.` };
    yield { from: 'gateways', to: 'riders', text: 'found', kind: 'ok', say: `${t.rider} sees ${name}, the plate of the car, and ${FAR[t.rider][d]} min.` };
  }

  *lapse(t) {
    const name = NAMES[t.driver];
    t.refused.push(t.driver);
    Object.assign(t, { state: 'searching', driver: null });
    this.pass(OFFER);
    yield { at: 'db', kind: 'bad', say: `10 seconds without an answer. Trip ${t.id} is "searching" again, and ${name} is not asked for it a second time.` };
  }

  /** What follows by itself after a part was stopped or started. */
  *settle() {
    const back = this.up('gateways') && Object.entries(this.phones).some(([d, p]) => p.trip && !(this.trip(p.trip).state === 'coming' && this.trip(p.trip).driver === d));
    this.pass(this.up('gateways') ? REPORT : FRESH + 1);
    if (back) { yield* this.sync(); this.pass(0); }
    if (this.searching().length) yield* this.match();
  }
}

const FAULTS = [['', 'Nothing'], ['silent', 'Dana does not answer'], ['reply', 'A reply to Dana is lost'], ['two', 'Two matchers run']];

class RideSharingTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow a request, hop by hop. Or ask for cars yourself, and stop a part to see what still works.';
  World = RideSharing;
  cards = [
    ['riders', 'Riders\' phones', 'Ana and Ben', null], ['api', 'API servers', 'requests and answers', 'Stop'], ['db', 'PostgreSQL', 'the truth about trips', 'Stop'],
    ['drivers', 'Drivers\' phones', 'Dana, Emre, Finn', null], ['gateways', 'Gateways', 'open connections', 'Stop'], ['matcher', 'Matcher', 'a round every 2 s', 'Stop'],
    ['log', 'Log', 'trails of the trips', 'Stop'], ['list', 'Redis', 'free drivers, by place', 'Stop'], ['routes', 'Route servers', 'minutes on the road', 'Stop'],
  ];
  wires = [['riders', 'api'], ['riders', 'gateways'], ['drivers', 'gateways'], ['api', 'db'], ['api', 'gateways'], ['matcher', 'db'], ['matcher', 'gateways'], ['matcher', 'list'], ['matcher', 'routes'], ['gateways', 'list'], ['gateways', 'log']];
  actions = [['ana', 'Ana asks'], ['both', 'Ana and Ben ask'], ['report', 'Four seconds go by'], ['cancel', 'Ana cancels'], ['arrive', 'The rides end']];
  script = ['ana', 'report', 'arrive', 'both', 'cancel', 'arrive'];

  controls() {
    return [...super.controls(),
      this.choice('What goes wrong', FAULTS, '', v => { this.fault = v; if (!this.story) this.setup(); }),
      this.choice('The matcher looks at riders', [['together', 'All together'], ['turn', 'In turn']], 'together', v => { this.rule = v; if (!this.story) this.setup(); })];
  }
  setup() { this.world.fault = this.fault ?? ''; this.world.rule = this.rule ?? 'together'; }
  begin(name) { this.setup(); super.begin(name); }

  flip(id) {
    if (this.story) return;
    super.flip(id);
    this.run('settle');
  }

  holds(w) {
    const live = w.trips.filter(t => LIVE.includes(t.state)), free = [...w.list.keys()];
    return {
      riders: live.length ? `${and(live.map(t => t.rider))} waiting` : 'Nobody waits', api: 'Keep nothing',
      db: live.map(t => `${t.id}: ${t.state}${t.driver ? `, ${NAMES[t.driver]}` : ''}`).join(' · ') || 'No open trip',
      drivers: Object.entries(w.phones).filter(([, p]) => p.trip).map(([d, p]) => `${NAMES[d]}: trip ${p.trip}`).join(' · ') || 'All free',
      gateways: 'Only connections', matcher: w.searching().length ? 'Somebody waits' : 'Nothing to do',
      log: `${w.trail} ${w.trail === 1 ? 'position' : 'positions'}`, list: free.length ? and(free.map(d => NAMES[d])) : 'Empty', routes: 'The map',
    };
  }
}
define('tour-ride-sharing', RideSharingTour);
