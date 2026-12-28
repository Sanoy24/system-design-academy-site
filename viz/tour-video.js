// The finished design of chapter 11.9. Ana uploads short films, Ben watches them. A film here has 3 parts of 2 segments. Time is kept in seconds.
import { define } from './base.js';
import { Tour, World } from './tour.js';

const DAY = 86400, LEASE = 300, PARTS = 3, EACH = 2, SEGMENT = 6, ALL = PARTS * EACH, ROUND = 3;
const count = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/**
 * The design with no drawing. `store` and `cache` hold the names of files; a name contains the attempt that made it.
 * `ben.film` is what the player has open: it keeps the list and the ticket, so it needs the API only to start.
 */
export class Video extends World {
  parts = { api: 'The API servers', db: 'PostgreSQL', store: 'Object storage', encoders: 'The encoders', cdn: 'The CDN' };
  fault = '';                       // '', 'crash', 'slow' or 'net'
  av1 = true;                       // Ben's device can play AV1
  now = 0;
  films = [];                       // { id, state, jobs, left, won, master, codecs, plays }
  store = new Set();
  cache = new Set();
  ben = { film: null, codec: '', next: 0, buffer: 0, quality: '', stalled: 0, saved: {} };

  film(id) { return this.films.find(f => f.id === id); }
  get newest() { return this.films.findLast(f => f.state !== 'deleted'); }
  waiting() { return this.films.flatMap(f => f.jobs); }
  /** Names of the files that a player of this film may ask for. */
  names(f, codec, seg) { const p = Math.floor(seg / EACH); return q => `${f.id}/${codec}/${p + 1}-${f.won[p]}/${q}/${seg + 1}`; }

  toggle(id) {
    const [text, kind] = super.toggle(id), off = kind === 'bad';
    if (id === 'cdn' && off) this.cache.clear();
    const about = {
      api: ['New plays start again.', 'Nobody can start a film or upload one. Films that are running go on.'],
      db: ['The API servers can answer again.', 'No play can start and no job can be taken. Films that are running go on.'],
      store: ['Every file is there.', 'What the CDN holds can still be watched. The rest cannot, and nothing can be encoded.'],
      encoders: ['They take the jobs that wait.', 'Uploads are accepted, and their jobs wait. Watching is not affected.'],
      cdn: ['It starts empty and fills with each first request.', 'Nobody can watch: the storage could not serve all viewers alone.'],
    }[id][off ? 1 : 0];
    return [`${text} ${about}`, kind];
  }

  // ---- Ana ----
  *upload() {
    this.now += 60;
    if (!this.up('api')) { yield { from: 'ana', to: 'api', text: 'POST', kind: 'bad', say: 'No API server answers. The app keeps the film and tries again with the same key.' }; return; }
    yield { from: 'ana', to: 'api', text: 'POST', say: 'Ana chooses a film. The app sends its title and size with a key of its own, and no picture yet.' };
    if (!this.up('db')) {
      yield { from: 'api', to: 'db', text: 'INSERT', kind: 'bad', say: 'The database does not answer.' };
      yield { from: 'api', to: 'ana', text: '503', kind: 'bad', say: '503. Nothing is stored. The app tries again later.' };
      return;
    }
    const f = { id: this.films.length + 1, state: 'uploading', jobs: [], left: 0, won: [], master: '', codecs: [], plays: 0 };
    this.films.push(f);
    yield { from: 'api', to: 'db', text: `film ${f.id}`, say: `A row for film ${f.id}: "waiting for the bytes".` };
    yield { from: 'api', to: 'ana', text: '201', say: '201, with a signed address for each piece of the file.' };
    if (!this.up('store')) { yield { from: 'ana', to: 'store', text: 'piece 1', kind: 'bad', say: 'Object storage does not answer. The app keeps trying. Each piece that has arrived would stay.' }; f.state = 'deleted'; yield { at: 'ana', kind: 'bad', say: `Ana gives up. A worker removes the row of film ${f.id} after two days.` }; return; }
    this.store.add(`${f.id}/original`);
    yield { from: 'ana', to: 'store', text: 'pieces', say: 'The app sends the file in pieces, straight to object storage. If the network fails, only one piece is sent again.' };
    f.state = 'working';
    f.jobs.push({ kind: 'plan', codec: 'h264' });
    yield { from: 'ana', to: 'api', text: 'uploaded', say: 'The app reports that all pieces are there.' };
    yield { from: 'api', to: 'db', text: 'job', kind: 'ok', say: `202. One job for film ${f.id} is stored: "plan".` };
    yield* this.work();
  }

  *erase() {
    this.now += 60;
    const f = this.newest;
    if (!f) { yield { at: 'ana', say: 'There is no film to delete. Let Ana upload one first.' }; return; }
    if (!this.up('api')) { yield { from: 'ana', to: 'api', text: 'DELETE', kind: 'bad', say: `No API server answers. Film ${f.id} stays.` }; return; }
    yield { from: 'ana', to: 'api', text: 'DELETE', say: `Ana deletes film ${f.id}.` };
    if (!this.up('db')) { yield { from: 'api', to: 'db', text: 'delete', kind: 'bad', say: 'The database does not answer.' }; yield { from: 'api', to: 'ana', text: '503', kind: 'bad', say: `503. Film ${f.id} is not deleted.` }; return; }
    f.state = 'deleted';
    f.master = '';
    f.jobs = [{ kind: 'erase', turn: 1 }];
    yield { from: 'api', to: 'db', text: 'delete', say: `One transaction: film ${f.id} is marked, so no new play can start, and two jobs to erase it are stored, one for now and one for tomorrow.` };
    yield { from: 'api', to: 'ana', text: '204', kind: 'ok', say: '204. The film is gone from every page.' };
    yield* this.work();
  }

  /** Many people have watched the newest film. */
  *popular() {
    this.now += 3600;
    const f = this.newest;
    if (!f?.master) { yield { at: 'db', say: 'No film can be watched yet, so none can become popular.' }; return; }
    if (f.codecs.includes('av1') || f.jobs.length) { yield { at: 'db', say: `Film ${f.id} ${f.jobs.length ? 'is being made in AV1 already' : 'has AV1 already. Nothing to do'}.` }; return; }
    f.plays += 200;
    if (!this.up('db')) { yield { at: 'api', kind: 'bad', say: 'People watch, but the database does not answer, so nobody counts. The sums of a few seconds are lost.' }; return; }
    f.jobs.push({ kind: 'plan', codec: 'av1' });
    yield { at: 'db', say: `Film ${f.id} has now been watched 200 times in full. From here on, the bytes that AV1 saves are worth more than the work to make it. A job is stored.` };
    yield* this.work();
  }

  // ---- the encoders ----
  *work() {
    for (;;) {
      const f = this.films.find(x => x.jobs.length), job = f?.jobs[0];
      if (!job) return;
      if (!this.up('encoders')) { yield { at: 'db', kind: 'bad', say: `No encoder is running. ${count(this.waiting().length, 'job')} ${this.waiting().length === 1 ? 'waits' : 'wait'} in the database.` }; return; }
      if (!this.up('db')) { yield { from: 'encoders', to: 'db', text: 'job?', kind: 'bad', say: 'The encoders cannot reach the line of jobs. They ask again every second.' }; return; }
      if (!this.up('store')) { yield { from: 'encoders', to: 'store', text: 'read', kind: 'bad', say: 'Object storage does not answer. The job stays, and is due again in five minutes.' }; return; }
      yield* job.kind === 'erase' ? this.wipe(f, job) : job.kind === 'plan' ? this.plan(f, job) : job.kind === 'publish' ? this.publish(f, job) : this.encode(f, job);
    }
  }

  *plan(f, job) {
    yield { from: 'store', to: 'encoders', text: 'index', say: `An encoder reads only the index of film ${f.id}: how long it is, and where its key frames are.` };
    f.jobs = Array.from({ length: PARTS }, (_, i) => ({ kind: 'part', part: i, attempt: 0, codec: job.codec }));
    f.left = PARTS;
    f.making = [];
    yield { from: 'encoders', to: 'db', text: `${PARTS} parts`, say: `One transaction: "plan" is done, there are ${PARTS} jobs, one for each part, and a counter says ${PARTS} left.` };
  }

  *encode(f, job) {
    job.attempt++;
    const n = job.part + 1, first = job.attempt === 1 && n === 2, folder = a => `${f.id}/${job.codec}/${n}-${a}`;
    const files = a => ['360p', '1080p'].flatMap(q => Array.from({ length: EACH }, (_, i) => `${folder(a)}/${q}/${job.part * EACH + i + 1}`));
    yield { from: 'store', to: 'encoders', text: `part ${n}`, say: `An encoder takes part ${n}, attempt ${job.attempt}, and reads only that part of the original.` };
    if (first && this.fault === 'crash') {
      this.store.add(files(1)[0]);
      this.now += LEASE;
      yield { at: 'encoders', kind: 'bad', say: `The encoder dies with half of part ${n} written. After five minutes the job is due again. Nobody else has to start over.` };
      return;
    }
    if (first && this.fault === 'slow') {
      this.now += LEASE;
      yield { at: 'encoders', kind: 'bad', say: `This encoder is very slow. After five minutes the job is given to another one, although the first still works.` };
      job.attempt++;
      yield { from: 'store', to: 'encoders', text: `part ${n}`, say: `A second encoder reads part ${n}, as attempt 2.` };
    }
    files(job.attempt).forEach(x => this.store.add(x));
    yield { from: 'encoders', to: 'store', text: `${n}-${job.attempt}`, say: `It writes ${EACH} segments in each quality, in ${job.codec === 'av1' ? 'AV1' : 'H.264'}, into the folder ${n}-${job.attempt}. The number of the attempt is part of the name.` };
    f.making[job.part] = job.attempt;
    f.left--;
    f.jobs.shift();
    if (!f.left) f.jobs.push({ kind: 'publish', codec: job.codec });
    yield { from: 'encoders', to: 'db', text: `${f.left} left`, say: `One transaction: part ${n} is done by attempt ${job.attempt}, and the counter says ${f.left} left.${f.left ? '' : ' Whoever reaches 0 stores the job "publish".'}` };
    if (first && this.fault === 'slow') {
      files(1).forEach(x => this.store.add(x));
      yield { from: 'encoders', to: 'store', text: `${n}-1`, say: `Now the slow encoder is ready, too, and writes into its own folder ${n}-1. No file of attempt 2 is touched.` };
      yield { from: 'encoders', to: 'db', text: 'done?', kind: 'bad', say: `It wants to report part ${n}, but the job is done already. The counter does not move.` };
    }
  }

  *publish(f, job) {
    this.store.add(`${f.id}/${job.codec}/list`);
    yield { from: 'encoders', to: 'store', text: 'playlists', say: `The playlists are written. They name the folder that won for each part: ${f.making.map((a, i) => `${i + 1}-${a}`).join(', ')}.` };
    // one build at a time, and H.264 comes first
    f.wonBy = { ...f.wonBy, [job.codec]: f.making };
    f.codecs.push(job.codec);
    f.master = f.codecs.join('+');
    f.state = 'ready';
    f.jobs = [];
    yield { from: 'encoders', to: 'db', text: 'ready', kind: 'ok', say: `Only now the row of film ${f.id} points to them. ${job.codec === 'av1' ? 'New plays can choose AV1. Those that are running keep H.264.' : 'The film can be watched.'}` };
  }

  *wipe(f, job) {
    const mine = set => [...set].filter(n => n.startsWith(`${f.id}/`));
    mine(this.store).forEach(n => this.store.delete(n));
    yield { from: 'encoders', to: 'store', text: 'erase', say: `A worker erases every file under ${f.id}/${job.turn === 2 ? ' a second time. A slow encoder might have written one after the first pass' : ': the original, all qualities, all attempts'}.` };
    if (this.up('cdn')) {
      const had = mine(this.cache).length;
      mine(this.cache).forEach(n => this.cache.delete(n));
      yield { from: 'encoders', to: 'cdn', text: 'purge', say: `Then the CDN is told to forget film ${f.id}${had ? `. It held ${count(had, 'segment')}` : ''}. The other order would let it fetch a file once more.` };
    } else yield { from: 'encoders', to: 'cdn', text: 'purge', kind: 'bad', say: 'The CDN does not answer. It has nothing to forget while it is empty.' };
    f.jobs.shift();
    if (job.turn === 1) { f.jobs.push({ kind: 'erase', turn: 2 }); this.now += DAY; yield { at: 'db', say: 'The first pass is done. A day goes by.' }; }
    else yield { from: 'encoders', to: 'db', text: 'done', kind: 'ok', say: `Nothing is left of film ${f.id}.` };
  }

  // ---- Ben ----
  *watch() {
    this.now += 60;
    const b = this.ben;
    let f = this.film(b.film);
    if (!f) {
      f = yield* this.play();
      if (!f) return;
    } else yield { at: 'ben', say: `The player has film ${f.id} open, with its list and its ticket. To go on it needs only the CDN.` };
    for (let i = 0; i < ROUND && b.next < ALL; i++) if (!(yield* this.segment(f))) return;
    const ended = b.next >= ALL, at = ended ? 0 : b.next * SEGMENT;
    if (this.up('api') && this.up('db')) {
      b.saved[f.id] = at;
      if (ended) f.plays++;
      yield { from: 'ben', to: 'api', text: 'report', say: `The player reports: ${ended ? 'watched to the end' : `at ${at} s`}, waited ${b.stalled} s.` };
      yield { from: 'api', to: 'db', text: 'position', kind: 'ok', say: 'The API server collects the reports of one second and stores them in one statement.' };
    } else yield { from: 'ben', to: 'api', text: 'report', kind: 'bad', say: 'The report is lost, and the film goes on. The next report contains the newer position anyway.' };
    if (ended) this.close();
  }

  close() { Object.assign(this.ben, { film: null, next: 0, buffer: 0, quality: '', stalled: 0 }); }

  *play() {
    const b = this.ben;
    if (!this.up('api')) { yield { from: 'ben', to: 'api', text: 'play', kind: 'bad', say: 'No API server answers, so no new play can start.' }; return null; }
    yield { from: 'ben', to: 'api', text: 'play', say: 'Ben presses "play".' };
    if (!this.up('db')) { yield { from: 'api', to: 'db', text: 'film?', kind: 'bad', say: 'The database does not answer.' }; yield { from: 'api', to: 'ben', text: '503', kind: 'bad', say: '503. The app offers to try again.' }; return null; }
    const f = this.newest;
    yield { from: 'db', to: 'api', text: 'film', say: f?.master ? `Film ${f.id} is ready.` : f ? `Film ${f.id} is there, but it is not ready.` : 'There is no film.' };
    if (!f?.master) { yield { from: 'api', to: 'ben', text: f ? '409' : '404', kind: 'bad', say: f ? '409: still being prepared. The app shows how far it is.' : '404. Ana has to upload a film first.' }; return null; }
    b.film = f.id;
    b.codec = this.av1 && f.codecs.includes('av1') ? 'av1' : 'h264';
    b.next = (b.saved[f.id] ?? 0) / SEGMENT;
    yield { from: 'api', to: 'ben', text: '200', kind: 'ok', say: `200: the address of the list, a ticket for all files of film ${f.id} for two hours, and "continue at ${b.next * SEGMENT} s". The player takes ${b.codec === 'av1' ? 'AV1' : f.codecs.includes('av1') ? 'H.264, because this device cannot play AV1' : 'H.264'}.` };
    return f;
  }

  /** One segment. False when the film cannot go on. */
  *segment(f) {
    const b = this.ben, slow = this.fault === 'net';
    f.won = f.wonBy?.[b.codec] ?? [];
    // begins low; then high, as long as the network carries it or the buffer is full
    const quality = b.buffer < SEGMENT || slow ? '360p' : '1080p';
    const why = b.buffer < SEGMENT ? 'The buffer is almost empty, so it takes the smallest quality' : slow ? `The last segment came slowly, so it asks for less, with ${b.buffer} s still in the buffer` : `The buffer holds ${b.buffer} s and the network is fast`;
    const file = this.names(f, b.codec, b.next)(quality), n = b.next + 1;
    if (!this.up('cdn')) { yield { from: 'ben', to: 'cdn', text: `${n}`, kind: 'bad', say: `The CDN does not answer. ${b.buffer ? `The player shows the ${b.buffer} s that it has, then it waits.` : 'The player waits.'}` }; b.stalled += SEGMENT; b.buffer = 0; return false; }
    yield { from: 'ben', to: 'cdn', text: `${quality} · ${n}`, say: `${why}: segment ${n} in ${quality}.` };
    if (!this.cache.has(file)) {
      if (!this.up('store')) { yield { from: 'cdn', to: 'store', text: `${n}`, kind: 'bad', say: `The CDN does not have segment ${n}, and object storage does not answer. The film stops here.` }; b.stalled += SEGMENT; b.buffer = 0; return false; }
      if (!this.store.has(file)) { yield { from: 'store', to: 'cdn', text: '404', kind: 'bad', say: `Segment ${n} does not exist any more: film ${f.id} was deleted.` }; yield { from: 'cdn', to: 'ben', text: '404', kind: 'bad', say: 'The player stops and says that the film was removed.' }; this.close(); return false; }
      this.cache.add(file);
      yield { from: 'store', to: 'cdn', text: `${n}`, say: `The CDN does not have it, so it fetches it once from object storage, and keeps it.` };
    } else yield { at: 'cdn', say: 'The CDN has it already. Object storage is not asked.' };
    b.buffer = slow ? Math.max(SEGMENT, b.buffer) : Math.min(30, b.buffer + SEGMENT);
    b.quality = quality;
    b.next++;
    yield { from: 'cdn', to: 'ben', text: `${quality} · ${n}`, kind: 'ok', say: `Segment ${n} is in the buffer.${slow ? ' It took almost as long as it plays.' : ''}` };
    return true;
  }

  /** What follows by itself after a part was stopped or started. */
  *settle() { if (this.waiting().length) yield* this.work(); }
}

const FAULTS = [['', 'Nothing'], ['crash', 'An encoder dies'], ['slow', 'An encoder is very slow'], ['net', 'Ben\'s network is slow']];

class VideoTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow a film, hop by hop. Or upload and watch yourself, and stop a part to see what still works.';
  World = Video;
  cards = [
    ['ana', 'Ana\'s app', 'uploads', null], ['api', 'API servers', 'start plays', 'Stop'], ['ben', 'Ben\'s player', 'chooses the quality', null],
    ['db', 'PostgreSQL', 'films and jobs', 'Stop'], ['store', 'Object storage', 'originals and segments', 'Stop'], ['cdn', 'CDN', 'copies near the viewers', 'Stop'],
    ['encoders', 'Encoders', 'a part each', 'Stop'],
  ];
  wires = [['ana', 'api'], ['ana', 'store'], ['api', 'db'], ['ben', 'api'], ['ben', 'cdn'], ['cdn', 'store'], ['encoders', 'store'], ['encoders', 'db']];
  actions = [['upload', 'Ana uploads a film'], ['watch', 'Ben watches'], ['popular', '200 people watch'], ['erase', 'Ana deletes the newest film']];
  script = ['upload', 'watch', 'watch', 'popular', 'watch', 'erase', 'watch'];

  controls() {
    return [...super.controls(),
      this.choice('What goes wrong', FAULTS, '', v => { this.fault = v; if (!this.story) this.setup(); }),
      this.choice('Ben\'s device can play', [['yes', 'AV1 and H.264'], ['no', 'H.264 only']], 'yes', v => { this.old = v === 'no'; if (!this.story) this.setup(); })];
  }
  setup() { this.world.fault = this.fault ?? ''; this.world.av1 = !this.old; }
  begin(name) { this.setup(); super.begin(name); }

  flip(id) {
    if (this.story) return;
    super.flip(id);
    this.run('settle');
  }

  holds(w) {
    const live = w.films.filter(f => f.state !== 'deleted'), b = w.ben, jobs = w.waiting().length;
    return {
      ana: count(live.length, 'film'), api: 'Keep nothing',
      ben: b.film ? `Film ${b.film}, at ${b.next * SEGMENT} s${b.quality ? `, ${b.quality}` : ''}` : 'Nothing open',
      db: `${live.map(f => `Film ${f.id}: ${f.state === 'ready' && f.jobs.length ? 'ready, more to come' : f.state}`).join(' · ') || 'No film'}${jobs ? ` · ${count(jobs, 'job')}` : ''}`,
      store: count(w.store.size, 'file'), cdn: count(w.cache.size, 'segment'),
      encoders: jobs ? 'Work is waiting' : 'No job',
    };
  }
}
define('tour-video', VideoTour);
