// The finished design of chapter 11.8. Ben and Cem follow Ana, who has few followers, and Star, who has 50 million. Time is kept in seconds.
import { define } from './base.js';
import { Tour, World } from './tour.js';

const DAY = 86400, LEASE = 30, LIST = 7 * DAY, BOARD = 4 * DAY, PAGE = 5;
const NAME = { ana: 'Ana', star: 'Star', ben: 'Ben', cem: 'Cem' };
const names = posts => posts.length ? posts.map(p => `${NAME[p.author]} ${p.id}`).join(', ') : 'nothing';
const count = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/**
 * The design with no drawing. The shards hold posts, follows and jobs. Redis holds a list of post numbers for each reader.
 * `ready` is false while a list is being rebuilt: the mark at its end says that the list knows nothing older.
 */
export class SocialFeed extends World {
  parts = { api: 'The API servers', db: 'The shards', workers: 'The workers', redis: 'Redis', server: 'The feed servers' };
  fault = '';                       // '', 'crash' or 'race'
  now = 0;
  made = 0;
  posts = [];                       // { id, author, at, live, board }
  follows = { ben: new Set(['ana', 'star']), cem: new Set(['ana', 'star']) };   // the truth, on the reader's shard
  followers = { ana: new Set(['ben', 'cem']) };                                   // the copy, on Ana's shard
  jobs = [];                        // { post } or { user, wanted }
  lists = { ben: { ids: [], ready: true, at: 0 }, cem: { ids: [], ready: true, at: 0 } };
  known = { ben: ['ana', 'star'], cem: ['ana', 'star'] };                         // follow lists in Redis
  bodies = new Map();               // id -> true, or false for "deleted"
  board = [];                       // ids in the memory of the feed servers
  loaded = true;                    // the feed servers have a board
  shown = { ben: null, cem: null };
  complete = { ben: true, cem: true };

  post(id) { return this.posts.find(p => p.id === id); }
  /** What a perfect feed would show. */
  right(u) { return this.posts.filter(p => p.live && this.follows[u].has(p.author)).reverse().slice(0, PAGE).map(p => p.id); }

  elapse(seconds) {
    this.now += seconds;
    for (const u of ['ben', 'cem']) if (this.lists[u] && this.now - this.lists[u].at >= LIST) { delete this.lists[u]; delete this.known[u]; }
    for (const id of this.bodies.keys()) if (this.now - this.post(id).at >= BOARD) this.bodies.delete(id);
    this.board = this.board.filter(id => this.now - this.post(id).at < BOARD);
  }

  toggle(id) {
    const [text, kind] = super.toggle(id), off = kind === 'bad';
    if (id === 'redis' && off) { this.lists = {}; this.known = {}; this.bodies.clear(); }
    if (id === 'server' && off) { this.board = []; this.loaded = false; }
    const about = {
      api: ['People can post and follow again.', 'Nobody can post, follow or delete. Reading goes on.'],
      db: ['Every committed post is there.', 'No new post is stored. Feeds are still read from Redis and the board.'],
      workers: ['They take the jobs that wait.', 'Posts of ordinary accounts reach no list. Their jobs wait in the shards.'],
      redis: ['It starts empty. Each list is made again when its reader opens the feed.', 'All lists are gone. What is on the board can still be shown.'],
      server: ['They load the board before they take requests.', 'No feed can be read. Posting goes on.'],
    }[id][off ? 1 : 0];
    return [`${text} ${about}`, kind];
  }

  // ---- writing ----
  *ana() { yield* this.write('ana'); }
  *star() { yield* this.write('star'); }

  *write(author) {
    this.elapse(5);
    const Who = NAME[author];
    if (!this.up('api')) { yield { from: author, to: 'api', text: 'POST', kind: 'bad', say: `No API server answers. The app keeps ${Who}'s text and tries again with the same key.` }; return; }
    yield { from: author, to: 'api', text: 'POST', say: `${Who} presses "post". The app sends the text with a key of its own, so that a repeat is harmless.` };
    if (!this.up('db')) {
      yield { from: 'api', to: 'db', text: 'BEGIN', kind: 'bad', say: `The shard of ${Who} does not answer.` };
      yield { from: 'api', to: author, text: '503', kind: 'bad', say: '503. Nothing is stored. The app keeps the text and tries again.' };
      return;
    }
    const p = this.store(author);
    yield { from: 'api', to: 'db', text: 'COMMIT', say: p.board
      ? `${Who} has 50 million followers, so post ${p.id} is stored with "board". One row, and no job: nothing will be copied.`
      : `${Who} has few followers. One transaction stores post ${p.id} and a job for the workers.` };
    if (this.up('redis')) this.bodies.set(p.id, true);
    yield { from: 'api', to: author, text: '201', kind: 'ok', say: `201. ${Who} sees the post at once, because the app adds it to its own screen.` };
    if (p.board) yield* this.poll();
    yield* this.work();
  }

  store(author) {
    const p = { id: ++this.made, author, at: this.now, live: true, board: author === 'star' };
    this.posts.push(p);
    if (!p.board) this.jobs.push({ post: p.id });
    return p;
  }

  /** Each feed server asks the shards once a second what is new for the board. */
  *poll() {
    if (!this.up('server') || !this.loaded || !this.up('db')) return;
    const on = this.posts.filter(p => p.board && p.live && this.now - p.at < BOARD).map(p => p.id);
    if (on.join() === this.board.join()) return;
    const fresh = on.filter(id => !this.board.includes(id)), gone = this.board.filter(id => !on.includes(id));
    this.board = on;
    yield { from: 'db', to: 'server', text: fresh.length ? `post ${fresh.at(-1)}` : 'deleted', say: `Within a second, each of the 27 feed servers has asked what changed on the board. ${fresh.length ? `It now has post ${fresh.join(', ')}.` : `Post ${gone.join(', ')} is taken down.`} That is 27 copies, not 50 million.` };
  }

  *erase() {
    this.elapse(5);
    const p = this.posts.findLast(x => x.live);
    if (!p) { yield { at: 'api', say: 'There is no post to delete. Let somebody post first.' }; return; }
    const Who = NAME[p.author];
    if (!this.up('api')) { yield { from: p.author, to: 'api', text: 'DELETE', kind: 'bad', say: `No API server answers. Post ${p.id} stays until ${Who} tries again.` }; return; }
    yield { from: p.author, to: 'api', text: 'DELETE', say: `${Who} deletes post ${p.id}.` };
    if (!this.up('db')) { yield { from: 'api', to: 'db', text: 'erase', kind: 'bad', say: 'The shard does not answer.' }; yield { from: 'api', to: p.author, text: '503', kind: 'bad', say: `503. Post ${p.id} is not deleted.` }; return; }
    p.live = false;
    yield { from: 'api', to: 'db', text: 'erase', say: `The text in the row of post ${p.id} is emptied. No list is touched.` };
    if (this.up('redis')) {
      this.bodies.set(p.id, false);
      yield { from: 'api', to: 'redis', text: 'deleted', say: `In Redis, the text of post ${p.id} is replaced by "deleted". The number may stay in the lists: it leads to nothing.` };
    }
    yield { from: 'api', to: p.author, text: '204', kind: 'ok', say: `204. Post ${p.id} is deleted.` };
    if (p.board) yield* this.poll();
  }

  *change() {
    this.elapse(5);
    const wanted = !this.follows.ben.has('ana');
    if (!this.up('api')) { yield { from: 'ben', to: 'api', text: wanted ? 'PUT' : 'DELETE', kind: 'bad', say: 'No API server answers. Nothing changes.' }; return; }
    yield { from: 'ben', to: 'api', text: wanted ? 'PUT' : 'DELETE', say: `Ben ${wanted ? 'follows Ana again' : 'stops following Ana'}.` };
    if (!this.up('db')) { yield { from: 'api', to: 'db', text: 'follows', kind: 'bad', say: 'Ben\'s shard does not answer.' }; yield { from: 'api', to: 'ben', text: '503', kind: 'bad', say: '503. Nothing changes.' }; return; }
    this.follows.ben[wanted ? 'add' : 'delete']('ana');
    this.jobs = this.jobs.filter(j => !j.user);
    this.jobs.push({ user: 'ben', wanted });
    yield { from: 'api', to: 'db', text: 'COMMIT', say: 'One transaction on Ben\'s shard changes the follow list and stores a job for the shard of Ana.' };
    if (this.up('redis')) {
      this.known.ben = [...this.follows.ben];
      yield { from: 'api', to: 'redis', text: 'follow list', say: `Ben's follow list in Redis is replaced.${wanted ? '' : ' From now on, each page leaves out Ana\'s posts, although their numbers are still in the list.'}` };
    }
    yield { from: 'api', to: 'ben', text: '200', kind: 'ok', say: '200.' };
    yield* this.work();
  }

  // ---- the workers ----
  *work() {
    if (!this.jobs.length) return;
    if (!this.up('workers')) { yield { at: 'db', kind: 'bad', say: `No worker is running. ${count(this.jobs.length, 'job')} ${this.jobs.length === 1 ? 'waits' : 'wait'} in the shards.` }; return; }
    if (!this.up('db')) return;
    for (const job of [...this.jobs]) yield* job.post ? this.fanOut(job) : this.followJob(job);
  }

  *fanOut(job) {
    const p = this.post(job.post), all = [...this.followers.ana].sort();
    if (!p.live) { this.drop(job); yield { from: 'workers', to: 'db', text: 'job', say: `Post ${p.id} is deleted already, so its job is closed.` }; return; }
    yield { from: 'workers', to: 'db', text: 'job', say: `A worker takes the job for post ${p.id} and reads Ana's followers, 1,000 at a time: ${all.map(u => NAME[u]).join(' and ') || 'nobody'}.` };
    if (!this.up('redis')) { yield { from: 'workers', to: 'redis', text: 'push', kind: 'bad', say: 'Redis does not answer. The job stays and is due again in 30 seconds.' }; return; }
    let dies = this.fault === 'crash' && all.length > 1;
    for (let i = 0; i < all.length; i++) {
      const u = all[i];
      yield* this.push(u, p.id);
      if (!dies) continue;
      dies = false;
      i = -1;
      this.now += LEASE;
      yield { at: 'workers', kind: 'bad', say: `The worker dies after ${NAME[u]}. Its position was not saved. After 30 seconds the job is due again, and another worker starts from the last saved position.` };
    }
    this.drop(job);
    yield { from: 'workers', to: 'db', text: 'done', kind: 'ok', say: `The job for post ${p.id} is done.` };
  }

  *push(u, id) {
    const list = this.lists[u];
    if (list) list.ids.unshift(id);
    yield { from: 'workers', to: 'redis', text: `${NAME[u]}: ${id}`, say: list
      ? `Post ${id} goes to the head of ${NAME[u]}'s list${list.ids.filter(x => x === id).length > 1 ? ', where it is now twice. A page shows it once' : ''}.`
      : `${NAME[u]} has no list, because the feed was not opened for a week or Redis lost it. LPUSHX does nothing then.` };
  }

  *followJob(job) {
    const Ana = this.followers.ana;
    yield { from: 'workers', to: 'db', text: 'follower row', say: `A worker ${job.wanted ? 'writes' : 'switches off'} the row "Ben follows Ana" on the shard of Ana. ${job.wanted ? 'From this commit on, new posts are copied to Ben.' : 'New posts of Ana are not copied to Ben any more.'}` };
    Ana[job.wanted ? 'add' : 'delete']('ben');
    if (job.wanted) {
      if (!this.up('redis')) { yield { from: 'workers', to: 'redis', text: 'drop list', kind: 'bad', say: 'Redis does not answer. The job stays.' }; return; }
      delete this.lists.ben;
      yield { from: 'workers', to: 'redis', text: 'drop list', say: 'Only then the worker drops Ben\'s list. It lacks the older posts of Ana, and will be made again when Ben opens the feed.' };
    }
    this.drop(job);
  }

  drop(job) { this.jobs = this.jobs.filter(j => j !== job); }

  // ---- reading ----
  *ben() { yield* this.open('ben'); }
  *cem() { yield* this.open('cem'); }

  *open(u) {
    this.elapse(5);
    const Who = NAME[u], fail = function* (say) { yield { from: 'server', to: u, text: '503', kind: 'bad', say }; };
    if (!this.up('server')) { yield { from: u, to: 'server', text: 'GET', kind: 'bad', say: `No feed server answers. ${Who}'s app shows the posts that it had before.` }; return; }
    yield { from: u, to: 'server', text: 'GET /v1/feed', say: `${Who} opens the feed.` };
    if (!this.loaded) { yield* this.load(); if (!this.loaded) { yield* fail('503. A feed server without a board does not take requests.'); return; } }
    let known = this.known[u], ids = [], listKnows = false;
    const redis = this.up('redis'), db = this.up('db');
    if (!redis) {
      yield { from: 'server', to: 'redis', text: 'list?', kind: 'bad', say: 'Redis does not answer: no list, and no follow list.' };
      if (!db) { yield* fail('503. Without Redis and without the shards, nobody knows whom this person follows.'); return; }
      known = [...this.follows[u]];
      yield { from: 'db', to: 'server', text: 'follows', say: `The feed server reads ${Who}'s follow list from the shard. The shards could not make lists for everybody at once, so this page has the board only.` };
    } else {
      const list = this.lists[u];
      yield { from: 'redis', to: 'server', text: list?.ready ? count(list.ids.length, 'entry', 'entries') : 'no list', say: list?.ready
        ? `One round trip brings ${Who}'s list, ${count(list.ids.length, 'entry', 'entries')}, and the follow list.`
        : `${Who} has no ${list ? 'finished ' : ''}list in Redis. It must be made now.` };
      if (list?.ready) { ids = [...list.ids]; listKnows = true; list.at = this.now; }
      else if (!db) yield { from: 'server', to: 'db', text: 'collect', kind: 'bad', say: 'The shards do not answer, so no list can be made now.' };
      else { ids = yield* this.rebuild(u); listKnows = true; }
      if (!this.known[u] && db) this.known[u] = [...this.follows[u]];
      known = this.known[u];
      if (!known) { yield* fail('503. The follow list is neither in Redis nor can it be read from the shard.'); return; }
    }
    // the merge: the numbers of the list and of the board, without repeats
    const mine = [...new Set([...ids, ...this.board])].map(id => this.post(id)).filter(p => known.includes(p.author));
    const oldest = this.now - BOARD, onBoard = mine.filter(p => p.board), copied = mine.filter(p => !p.board && p.at > oldest);
    const left = [...new Set(ids)].length - new Set(ids.filter(id => known.includes(this.post(id).author))).size;
    yield { at: 'server', say: `The feed server merges: ${names(copied)} from the list, ${names(onBoard)} from the board in its own memory.${new Set(ids).size < ids.length ? ' A number that stands twice counts once.' : ''}${left ? ` ${count(left, 'entry', 'entries')} by people that ${Who} does not follow ${left === 1 ? 'is' : 'are'} left out.` : ''}` };
    let page = [...onBoard], whole = redis && listKnows;
    if (copied.length) {
      const here = copied.filter(p => this.bodies.has(p.id)), rest = copied.filter(p => !this.bodies.has(p.id));
      const gone = here.filter(p => !this.bodies.get(p.id));
      yield { from: 'redis', to: 'server', text: 'texts', say: `The texts come from Redis in one call.${gone.length ? ` ${names(gone)}: "deleted", so it is skipped.` : ''}${rest.length ? ` ${count(rest.length, 'text')} ${rest.length === 1 ? 'is' : 'are'} not there.` : ''}` };
      page.push(...here.filter(p => this.bodies.get(p.id)));
      if (rest.length && db) {
        yield { from: 'db', to: 'server', text: 'texts', say: 'What is missing in Redis is read from the shard that the number of the post names, and stored in Redis for the next reader.' };
        rest.forEach(p => this.bodies.set(p.id, p.live));
        page.push(...rest.filter(p => p.live));
      } else if (rest.length) { whole = false; yield { from: 'server', to: 'db', text: 'texts', kind: 'bad', say: 'The shard does not answer. These posts are left out for now.' }; }
    }
    // below the floor of the board, the shards are asked
    const older = this.posts.filter(p => p.at <= oldest && p.live && known.includes(p.author));
    if (page.length < PAGE && this.now >= BOARD && whole) {
      if (!db) { whole = false; yield { from: 'server', to: 'db', text: 'older', kind: 'bad', say: 'Older posts would come from the shards, which do not answer.' }; }
      else { page.push(...older); yield { from: 'db', to: 'server', text: 'older', say: `The board goes back four days. For what is older, the shards are asked directly: ${names(older.toReversed().slice(0, PAGE))}.` }; }
    }
    page = page.sort((a, b) => b.id - a.id).slice(0, PAGE);
    this.shown[u] = page.map(p => p.id);
    this.complete[u] = whole;
    yield { from: 'server', to: u, text: '200', kind: whole ? 'ok' : 'bad', say: `200 for ${Who}: ${names(page)}.${whole ? '' : ' With "complete": false, so the app says that some posts may be missing.'}` };
  }

  *rebuild(u) {
    const Who = NAME[u];
    this.lists[u] = { ids: [], ready: false, at: this.now };
    yield { from: 'server', to: 'redis', text: 'mark', say: `First the feed server makes a list for ${Who} that holds only a mark: "nothing older is known here". From now on, new posts land in it.` };
    const found = this.posts.filter(p => p.live && !p.board && this.follows[u].has(p.author)).map(p => p.id).reverse();
    this.known[u] = [...this.follows[u]];
    yield { from: 'db', to: 'server', text: 'collect', say: `Then it asks all 16 shards for the newest posts of everybody that ${Who} follows, except those on the board: ${names(found.map(id => this.post(id)))}.` };
    if (this.fault === 'race' && this.follows[u].has('ana') && this.up('api') && this.up('workers')) {
      const p = this.store('ana');
      this.bodies.set(p.id, true);
      yield { from: 'api', to: 'db', text: 'COMMIT', say: `At this moment Ana writes post ${p.id}. The answer of the shards does not contain it.` };
      const job = this.jobs.find(j => j.post === p.id);
      for (const x of [...this.followers.ana].sort()) yield* this.push(x, p.id);
      this.drop(job);
    }
    const list = this.lists[u], landed = list.ids;
    list.ids = [...landed, ...found];
    list.ready = true;
    yield { from: 'server', to: 'redis', text: 'write list', kind: 'ok', say: `The mark is replaced by what was found.${landed.length ? ` Post ${landed.join(', ')}, which landed above the mark meanwhile, stays.` : ''}` };
    return list.ids;
  }

  *load() {
    if (!this.up('db')) { yield { from: 'server', to: 'db', text: 'board?', kind: 'bad', say: 'The feed servers have just started and cannot load the board: the shards do not answer.' }; return; }
    this.board = this.posts.filter(p => p.board && p.live && this.now - p.at < BOARD).map(p => p.id);
    this.loaded = true;
    yield { from: 'db', to: 'server', text: 'board', kind: 'ok', say: `The feed servers load the board, all posts of large accounts from the last four days: ${names(this.board.map(id => this.post(id)))}.` };
  }

  *week() {
    // Ben looks every day, so that list stays
    for (let day = 0; day < 8; day++) { for (const p of ['ben']) if (this.lists[p]) this.lists[p].at = this.now; this.elapse(DAY); }
    yield { at: 'cem', say: `Eight days pass. Ben has opened the feed every day, Cem never. ${this.lists.cem ? '' : 'Cem\'s list has ended after a week, so nothing is copied for Cem. '}The board has dropped everything older than four days.` };
    yield* this.work();
  }

  /** What follows by itself after a part was stopped or started. */
  *settle() {
    if (this.up('server') && !this.loaded) yield* this.load();
    yield* this.poll();
    yield* this.work();
  }
}

const FAULTS = [['', 'Nothing'], ['crash', 'A worker dies halfway'], ['race', 'Ana posts during a rebuild']];

class SocialFeedTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow a story, hop by hop. Or let people post and read yourself, and stop a part to see what still works.';
  World = SocialFeed;
  cards = [
    ['ana', 'Ana\'s app', 'few followers', null], ['api', 'API servers', 'posts and follows', 'Stop'], ['db', 'PostgreSQL shards', 'the truth', 'Stop'],
    ['star', 'Star\'s app', '50 million followers', null], ['server', 'Feed servers', 'hold the board', 'Stop'], ['workers', 'Workers', 'copy to lists', 'Stop'],
    ['ben', 'Ben\'s app', 'follows both', null], ['redis', 'Redis', 'a list for each reader', 'Stop'], ['cem', 'Cem\'s app', 'follows both', null],
  ];
  wires = [['ana', 'api'], ['star', 'api'], ['api', 'db'], ['workers', 'db'], ['workers', 'redis'], ['server', 'redis'], ['server', 'db'], ['ben', 'server'], ['cem', 'server']];
  actions = [['ana', 'Ana posts'], ['star', 'Star posts'], ['ben', 'Ben opens the feed'], ['cem', 'Cem opens the feed'], ['change', 'Ben unfollows or follows Ana'], ['erase', 'Delete the newest post'], ['week', '8 days pass']];
  script = ['ana', 'ben', 'star', 'ben', 'change', 'ben', 'erase', 'week', 'ana', 'cem'];

  controls() { return [...super.controls(), this.choice('What goes wrong', FAULTS, '', v => { this.fault = v; if (!this.story) this.setup(); })]; }
  setup() { this.world.fault = this.fault ?? ''; }
  begin(name) { this.setup(); super.begin(name); }

  flip(id) {
    if (this.story) return;
    super.flip(id);
    this.run('settle');
  }

  holds(w) {
    const show = u => w.shown[u] ? `${w.shown[u].length ? `Shows ${w.shown[u].join(', ')}` : 'Shows no post'}${w.complete[u] ? '' : ' · may be incomplete'}` : 'Not opened yet';
    const list = u => w.lists[u] ? `${NAME[u]}: ${w.lists[u].ready ? w.lists[u].ids.join(', ') || 'empty' : [...w.lists[u].ids, 'mark'].join(', ')}` : `${NAME[u]}: no list`;
    const own = a => count(w.posts.filter(p => p.author === a && p.live).length, 'post');
    return {
      ana: own('ana'), star: own('star'), ben: show('ben'), cem: show('cem'), api: 'Keep nothing',
      db: `${count(w.posts.filter(p => p.live).length, 'post')} · ${count(w.jobs.length, 'job')}`,
      workers: w.jobs.length ? 'Work is waiting' : 'No job', redis: `${list('ben')} · ${list('cem')}`,
      server: w.loaded ? `Board: ${w.board.join(', ') || 'empty'}` : 'No board yet',
    };
  }
}
define('tour-social-feed', SocialFeedTour);
