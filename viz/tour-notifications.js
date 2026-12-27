// The finished design of chapter 11.4. A few messages are followed from the team that asks to the phone. Times are those of the chapter, not to scale.
import { define } from './base.js';
import { Tour, World } from './tour.js';

const LANES = { code: 0, order: 1, offer: 2 };
const NAMES = { code: 'login code', order: 'order news', offer: 'offer' };
const LIVES = { code: 60, order: 86400, offer: 14400 };   // seconds until the end time
const COMPANY = { push: 'The push service', email: 'The email company', sms: 'The SMS company' };
const WAY = { push: 'push', email: 'email', sms: 'SMS' };
const LEASE = 30, BREAK = 10;
const deliveries = n => n === 1 ? '1 delivery' : `${n} deliveries`;

/** The design with no drawing. A campaign has three people here instead of five million. */
export class Notifier extends World {
  parts = { api: 'The API servers', worker: 'The worker', db: 'PostgreSQL', senders: 'The senders', push: 'The push service', email: 'The email company', sms: 'The SMS company' };
  keys = false;         // do the companies know our key?
  now = 0;
  rows = [];            // the deliveries: { id, kind, channel, state, due, end, maybe, arrived, gone }
  asked = 0;            // notifications and campaigns stored
  request = null;       // the last request that was stored
  campaign = null;      // { made, size }
  offersOff = false;
  breaker = { push: 0, email: 0, sms: 0 };   // open until this time
  last = '';

  toggle(id) {
    const [text, kind] = super.toggle(id);
    return [`${text} ${kind === 'bad' ? this.stopped(id) : this.started(id)}`.trim(), kind];
  }

  stopped(id) {
    if (id === 'api') return 'Teams get no answer and must ask again with the same key. What is stored is still sent.';
    if (id === 'db') return 'Nothing can be accepted or claimed. Nothing that was accepted is lost.';
    if (id === 'senders') return 'All of them, in three zones, which should never happen. Requests are still accepted, and wait in the table.';
    if (id === 'worker') return 'Single messages do not need it. A campaign stops growing.';
    return 'From now on it gives no answer at all, and we cannot see why.';
  }

  started(id) {
    if (id === 'worker' && this.unmade) return `The campaign row says "made up to person ${this.campaign.made}". It goes on from there.`;
    if (id === 'senders') return 'They start with nothing in memory and read the table.';
    if (id === 'db') return 'Every committed row is there.';
    return id in COMPANY && this.breaker[id] > this.now ? 'We do not know it yet: our breaker is still open.' : '';
  }

  get unmade() { return this.campaign && this.campaign.made < this.campaign.size; }
  get waiting() { return this.rows.filter(r => r.state === 'pending').length; }
  get sending() { return this.rows.filter(r => r.state === 'sending').length; }
  /** After a missing answer: may this one be sent once more? */
  again(row) { return this.keys || row.kind !== 'offer'; }

  add(kind, channel) {
    this.rows.push({ id: this.rows.length + 1, kind, channel, state: 'pending', due: this.now, end: this.now + LIVES[kind], maybe: false, arrived: 0 });
  }

  // ---- a team asks ----
  *code() { yield* this.ask('code', ['sms'], 'Sam wants to sign in. The login team asks for a code by SMS.'); }
  *order() { yield* this.ask('order', ['push', 'email'], 'A parcel has left. The order team asks for one notification, on two channels.'); }

  /** Team, API server and the first word of the database. Returns true if the request can be stored. */
  *reach(text, say) {
    if (!this.up('api')) {
      this.last = 'no answer';
      yield { from: 'team', to: 'api', text, kind: 'bad', say: 'No answer. The team must ask again later, with the same key.' };
      return false;
    }
    yield { from: 'team', to: 'api', text, say };
    if (this.up('db')) return true;
    yield { from: 'api', to: 'db', text: 'store', kind: 'bad', say: 'The database does not answer, so nothing is stored.' };
    this.last = '503';
    yield { from: 'api', to: 'team', text: '503', kind: 'bad', say: 'The team is told 503. We never say "accepted" about something that is only in our memory.' };
    return false;
  }

  *ask(kind, channels, say) {
    if (!(yield* this.reach(NAMES[kind], say))) return;
    yield { from: 'api', to: 'db', text: 'COMMIT', say: `The key, the notification and ${deliveries(channels.length)}: one transaction, so all are stored or none.` };
    channels.forEach(c => this.add(kind, c));
    this.asked++;
    this.request = NAMES[kind];
    this.last = '202';
    yield { from: 'api', to: 'team', text: '202', kind: 'ok', say: '202 Accepted. It is on disk in two zones. Nothing has been sent yet.' };
  }

  *repeat() {
    if (!this.request) { yield { at: 'team', say: 'Nothing has been asked for yet, so there is nothing to repeat.' }; return; }
    if (!(yield* this.reach('same key', `The team never saw our answer, and sends the last request again (${this.request}), with the same key.`))) return;
    yield { from: 'api', to: 'db', text: 'key?', say: 'The key is in the table already. No new row is made.' };
    this.last = '202';
    yield { from: 'api', to: 'team', text: '202', kind: 'ok', say: '202 again, with the id of the first one.' };
  }

  *offers() {
    if (this.unmade) { yield { at: 'team', say: 'One campaign is still being made. On this map there is room for one at a time.' }; return; }
    if (!(yield* this.reach('campaign', 'The marketing team starts a campaign, with a list of people. Five million in the chapter, three here.'))) return;
    yield { from: 'api', to: 'db', text: '1 row', say: 'A campaign is one row at first, and its list. That takes a moment, however long the list is.' };
    this.campaign = { made: 0, size: 3 };
    this.asked++;
    this.request = 'campaign';
    this.last = '202';
    yield { from: 'api', to: 'team', text: '202', kind: 'ok', say: '202 Accepted. The offers do not exist yet.' };
    yield* this.make();
  }

  *make() {
    if (!this.up('worker')) { yield { at: 'worker', kind: 'bad', say: 'The worker is stopped, so nobody makes the offers. The campaign waits.' }; return; }
    if (!this.up('db')) { yield { from: 'worker', to: 'db', text: 'next batch', kind: 'bad', say: 'The database does not answer. The worker tries again later.' }; return; }
    while (this.unmade) {
      yield { from: 'worker', to: 'db', text: 'a batch', say: `The next offers, and "made up to person ${this.campaign.made + 1}", in one transaction. A crash cannot separate the two.` };
      this.campaign.made++;
      if (!this.offersOff) this.add('offer', this.campaign.made === 2 ? 'email' : 'push');
    }
    yield { at: 'worker', say: this.offersOff ? 'The list is done, but these people have turned offers off. For them, no offer was made.' : 'The campaign is made. Its offers wait in the bulk lane, behind everything else.' };
  }

  *off() {
    if (this.offersOff) { yield { at: 'user', say: 'Offers are off already.' }; return; }
    if (!this.up('api') || !this.up('db')) { yield { from: 'user', to: 'api', text: 'no offers', kind: 'bad', say: 'The change cannot be stored, and the app says so. The user must try again.' }; return; }
    yield { from: 'user', to: 'api', text: 'no offers', say: 'These people turn offers off. Some offers may be waiting already.' };
    yield { from: 'api', to: 'db', text: 'store', say: 'Stored, and answered with 204. Nobody searches for waiting offers: each is checked again just before it is sent.' };
    this.offersOff = true;
  }

  // ---- the senders ----
  *send() { yield* this.next(false); }
  *crash() { yield* this.next(true); }

  *next(dies) {
    if (!this.up('senders')) { yield { at: 'senders', kind: 'bad', say: 'The senders are stopped. Everything waits in the table.' }; return; }
    if (!this.up('db')) { yield { from: 'senders', to: 'db', text: 'what is due?', kind: 'bad', say: 'The database does not answer, so there is nothing to work on.' }; return; }
    yield { from: 'senders', to: 'db', text: 'what is due?', say: 'A sender asks for a due delivery, the most urgent lane first.' };
    const due = this.rows.filter(r => (r.state === 'pending' || r.state === 'sending') && r.due <= this.now);
    const row = due.filter(r => this.breaker[r.channel] <= this.now).sort((a, b) => LANES[a.kind] - LANES[b.kind] || a.due - b.due || a.id - b.id)[0];
    if (!row) { yield { at: 'senders', say: due.length ? 'What is due belongs to a company whose breaker is open. It waits, and no sender waits with it.' : 'Nothing is due now.' }; return; }
    const lost = row.state === 'sending', name = NAMES[row.kind];
    Object.assign(row, { state: 'sending', maybe: row.maybe || lost, due: this.now + LEASE });
    yield { from: 'db', to: 'senders', text: name, say: lost ? `The ${name}, by ${WAY[row.channel]}. It was claimed before, and that sender never came back. So it may have been sent.` : `The ${name}, by ${WAY[row.channel]}. It belongs to this sender for 30 seconds.` };
    const end = this.end(row, lost);
    if (end) {
      row.state = end[0];
      yield { from: 'senders', to: 'db', text: end[0], kind: 'bad', say: end[1] };
      return;
    }
    yield* this.call(row, name, dies);
  }

  /** A reason not to send this row at all: [state, sentence]. */
  end(row, lost) {
    const state = s => row.maybe ? 'unknown' : s;
    if (lost && !this.again(row)) return ['unknown', 'An offer is not worth a second message, and nobody can tell us whether the first one left. We write "unknown" and leave it.'];
    if (this.now >= row.end) return [state('expired'), `Its end time has passed. ${row.kind === 'code' ? 'A login code is useless after a minute' : 'It is old news'}, so it is not sent.`];
    if (row.kind === 'offer' && this.offersOff) return [state('suppressed'), 'This person has turned offers off since the offer was made. It is not sent.'];
    return null;
  }

  *call(row, name, dies) {
    const to = row.channel, trial = this.breaker[to] > 0;
    if (!this.up(to)) {
      if (dies) { yield { from: 'senders', to, text: name, kind: 'bad', say: 'The sender dies while it waits for an answer. The table still says "sending", until the 30 seconds are over.' }; return; }
      yield { from: 'senders', to, text: name, kind: 'bad', say: `No answer within 10 seconds. ${COMPANY[to]} may have the message or not.` };
      row.maybe = true;
      this.breaker[to] = this.now + BREAK;
      const again = this.again(row);
      row.state = again ? 'pending' : 'unknown';
      row.due = this.now + LEASE;
      yield { from: 'senders', to: 'db', text: row.state, kind: 'bad', say: again ? `We may ask again: ${this.keys ? 'the company would recognise our key' : `for ${row.kind === 'code' ? 'a login code' : 'order news'}, nothing is worse than twice`}. So it waits for a later try.` : 'We do not ask again: an offer twice annoys more than an offer missing.' };
      yield { at: 'senders', kind: 'bad', say: trial ? 'The trial has failed, so the breaker stays open for another 10 seconds.' : 'With the calls of other senders, five in a row have now failed. The breaker for this company opens for 10 seconds.' };
      return;
    }
    yield { from: 'senders', to, text: name, say: `The call goes out with our key, the delivery id ${row.id}.${trial ? ' It is the trial after a pause.' : ''}` };
    this.breaker[to] = 0;
    if (this.keys && row.arrived) yield { at: to, say: 'The company has seen this key. It sends nothing, and gives the first answer again.' };
    else {
      row.arrived++;
      yield { from: to, to: 'user', text: name, kind: row.arrived > 1 ? 'bad' : 'ok', say: row.arrived > 1 ? `The ${name} arrives a second time.` : `The ${name} arrives.` };
    }
    if (dies) { yield { at: 'senders', kind: 'bad', say: 'The sender dies before it can write down the answer. The table still says "sending", until the 30 seconds are over.' }; return; }
    yield { from: to, to: 'senders', text: '200', kind: 'ok', say: 'The company has accepted it. That is all this answer means.' };
    yield { from: 'senders', to: 'db', text: 'sent', say: 'Written down as "sent".' };
    row.state = 'sent';
  }

  // ---- later ----
  *report() {
    const row = this.rows.find(r => r.arrived && r.state !== 'delivered' && this.up(r.channel));
    if (!row) { yield { at: 'sms', say: 'The companies have nothing new to report.' }; return; }
    yield { at: row.channel, say: `${COMPANY[row.channel]} calls our API: delivery ${row.id} has arrived. The call is signed.` };
    if (!this.up('api') || !this.up('db')) { yield { at: 'api', kind: 'bad', say: 'We cannot store it and do not answer 204, so the company will call again later.' }; return; }
    const before = row.state;
    row.state = 'delivered';
    yield { from: 'api', to: 'db', text: 'delivered', kind: 'ok', say: before === 'sent' ? 'From "sent" to "delivered". It never goes back.' : `The table said "${before}", because an answer was missing. Now we know, and nobody will send it again.` };
  }

  *half() {
    this.now += 30;
    const over = this.rows.filter(r => r.state === 'sending' && r.due <= this.now).length;
    yield { at: 'senders', say: `Half a minute passes.${over ? ` The time of ${deliveries(over)} still marked "sending" is over, so another sender may take ${over === 1 ? 'it' : 'them'}.` : ''}` };
    if (this.unmade && this.up('worker')) yield* this.make();
  }
}

class NotificationsTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow a story, hop by hop. Or ask for messages yourself, let the senders work, and stop a part to see what still goes on.';
  World = Notifier;
  cards = [
    ['team', 'A team', 'asks', null], ['api', 'API servers', '3, in 3 zones', 'Stop all'], ['worker', 'Worker', 'makes campaigns', 'Stop'],
    ['user', 'People', 'phones, mailboxes', null], ['db', 'PostgreSQL', 'the truth and the line', 'Stop'], ['senders', 'Senders', '6, in 3 zones', 'Stop all'],
    ['push', 'Push service', 'Apple, Google', 'Stop'], ['email', 'Email company', 'outside', 'Stop'], ['sms', 'SMS company', 'outside', 'Stop'],
  ];
  wires = [['team', 'api'], ['api', 'db'], ['worker', 'db'], ['db', 'senders'], ['user', 'api'], ['senders', 'push'], ['senders', 'email'], ['senders', 'sms'], ['push', 'user'], ['email', 'user'], ['sms', 'user']];
  actions = [['code', 'Login code'], ['order', 'Order shipped'], ['offers', 'Campaign'], ['send', 'Send next'], ['crash', 'Send, then crash'], ['half', 'Wait 30 seconds'], ['report', 'Company reports'], ['repeat', 'Ask again'], ['off', 'Turn offers off']];
  script = ['offers', 'code', 'send', 'report', 'order', 'repeat', 'crash', 'send', 'half', 'send', 'off', 'send'];

  controls() {
    return [...super.controls(), this.choice('The companies know our key', [[false, 'No'], [true, 'Yes']], false, v => { this.keysOn = v; this.setup(); this.render(); })];
  }
  setup() { this.world.keys = !!this.keysOn; }

  holds(w) {
    const arrived = w.rows.filter(r => r.arrived), twice = arrived.filter(r => r.arrived > 1).length;
    const company = id => w.breaker[id] > w.now ? 'Breaker open' : `${w.rows.filter(r => r.channel === id && r.arrived).length} sent on`;
    return {
      team: w.last ? `Last: ${w.last}` : 'Nothing yet',
      api: `${w.asked} accepted`,
      worker: w.campaign ? `${w.campaign.made} of ${w.campaign.size} made` : 'No campaign',
      user: `${arrived.length} arrived${twice ? `, ${twice} twice` : ''}`,
      db: `${w.waiting} waiting${w.sending ? `, ${w.sending} sending` : ''}`,
      senders: w.offersOff ? 'Offers are off' : 'Hold nothing',
      push: company('push'), email: company('email'), sms: company('sms'),
    };
  }
}
define('tour-notifications', NotificationsTour);
