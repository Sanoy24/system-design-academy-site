// The finished design of chapter 11.6. Mia uploads photos, Sam looks at the newest one. Time is kept in seconds.
import { h } from '../app/dom.js';
import { define } from './base.js';
import { Tour, World } from './tour.js';

// How long, in seconds. FRESH and STALE are the max-age and stale-if-error of a picture.
const FRESH = 1800, STALE = 1200, SHORT = 10, GONE = 60;
const AGAIN = 900, LEASE = 120, DAY = 86400, LIFE = 90 * DAY;
const ACT = 15; // what one thing that a person does takes
// Sizes made after the upload live under v/, sizes made on demand under d/, where the lifecycle rule is.
const keyOf = (n, size) => `${size === 'large' ? 'd' : 'v'}/${n}/${size}`;
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const mins = s => s < 60 ? 'less than a minute' : count(Math.floor(s / 60), 'minute');
const left = s => s < 60 ? 'less than a minute' : count(Math.ceil(s / 60), 'more minute');
export const clock = s => s < DAY ? `minute ${Math.floor(s / 60)}` : `day ${Math.floor(s / DAY)}, minute ${Math.floor(s % DAY / 60)}`;

/**
 * The design with no drawing. A copy, in the edge or in Sam's browser, keeps `born`: when its answer
 * left the image server, so that its age is the same in both places. An event with `shows` puts photo
 * number `shows` on Sam's screen.
 */
export class ImageHost extends World {
  parts = { api: 'The API servers', db: 'PostgreSQL', edge: 'The CDN', img: 'The image servers', objects: 'Object storage', makers: 'The makers', worker: 'The worker' };
  fault = '';        // '', 'slow', 'crash', 'late' or 'purge'
  once = '';         // a fault for the next maker only, set by the story
  now = 0;
  photos = [];       // the rows: { n, state, at, deletedAt }
  jobs = [];         // { kind: 'make' or 'destroy', n, due, pass, tries }
  objects = new Map();   // key -> when it was stored
  edge = new Map();      // 'n/size' -> { status, etag, born, maxAge, stale }
  browser = new Map();   // the same, in Sam's browser
  pending = null;    // a maker that is still at work, or an answer that is still on its way

  get photo() { return this.photos.at(-1); }
  age(c) { return this.now - c.born; }
  fresh(c) { return !!c && this.age(c) < c.maxAge; }
  keys(n) { return [...this.objects.keys()].filter(k => k === `o/${n}` || k.startsWith(`v/${n}/`) || k.startsWith(`d/${n}/`)); }

  // ---- stopping and starting ----
  toggle(id) {
    const [text, kind] = super.toggle(id);
    let lost = '';
    if (kind === 'bad' && id === 'makers' && this.pending?.type === 'make') {
      const { job } = this.pending;
      if (job) job.due = this.now + LEASE;
      lost = job ? ` The work of the slow maker is lost. Its job can be taken again when its lease of 2 minutes ends.` : ' The work of the slow maker is lost.';
      this.pending = null;
    }
    if (kind === 'bad' && id === 'edge' && this.pending?.type === 'answer') {
      lost = ' The answer that was on its way to the edge is lost.';
      this.pending = null;
    }
    return [`${text} ${this.about(id, kind === 'bad')}${lost}`, kind];
  }

  about(id, off) {
    return {
      api: ['Uploads and deletes work again.', 'No uploads and no deletes. Pictures are still served.'],
      db: ['Every committed row is there.', 'No uploads and no deletes. Pictures come only from copies, for 50 minutes at most after they left the image server.'],
      edge: ['The edge has the copies that it had, and they are older now.', 'No picture can be fetched. Only a copy in Sam\'s own browser still shows.'],
      img: ['They keep nothing, so nothing is lost.', 'The edge can use its copies: 30 minutes, then 20 more by stale-if-error.'],
      objects: ['Every object is there.', 'No uploads. The edge serves its copies, and a 304 still works.'],
      makers: ['They take the jobs that are due.', 'New photos stay "processing". A large size that is missing comes as small, for 10 seconds.'],
      worker: ['It takes the jobs that are due.', 'Files of deleted photos stay longer. The image servers still refuse to serve them.'],
    }[id][off ? 1 : 0];
  }

  ready(job) {
    if (job.due > this.now || this.pending?.job === job || !this.up('db') || !this.up('objects')) return false;
    return this.up(job.kind === 'make' ? 'makers' : 'worker');
  }

  /** The story that follows by itself when this part was started: jobs that wait are taken. */
  after(id) { return this.up(id) && this.jobs.some(j => this.ready(j)) ? 'resume' : null; }

  *resume() { yield* this.run(); }

  *run() {
    for (const job of [...this.jobs].sort((a, b) => (a.kind === 'make' ? 0 : 1) - (b.kind === 'make' ? 0 : 1))) {
      if (!this.jobs.includes(job) || !this.ready(job)) continue;
      yield* job.kind === 'make' ? this.build(job) : this.destroy(job);
    }
  }

  // ---- the upload ----
  *upload() {
    this.now += ACT;
    yield* this.arrive('answer');
    const again = this.photo?.state === 'waiting' ? this.photo : null;
    const n = again ? again.n : this.photos.length + 1;
    yield { at: 'mia', say: again ? `The upload of photo ${n} never finished. Mia tries again, with the same upload_id.`
      : `Mia picks photo ${n}. Their page shows it at once, from the file on their own phone, before anything is sent.` };
    if (!this.up('api')) { yield { from: 'mia', to: 'api', text: 'POST', kind: 'bad', say: 'No answer from the API servers, so nothing is uploaded. Only Mia sees the photo.' }; return; }
    yield { from: 'mia', to: 'api', text: 'POST', say: 'POST /v1/photos: an upload_id, the length, the type and a checksum. No bytes of the photo.' };
    if (!this.up('db')) { yield* this.no503('api', 'mia', 'Nothing is uploaded.'); return; }
    if (!again) this.photos.push({ n, state: 'waiting', at: this.now });
    const p = this.photos[n - 1];
    yield { from: 'api', to: 'db', text: again ? 'same id?' : 'insert', say: again ? `There is a row for this upload_id already. It is the same photo ${n}, not a second one.` : `A row for photo ${n}, in state "waiting".` };
    yield { from: 'api', to: 'mia', text: again ? '200 + URL' : '201 + URL', kind: 'ok', say: 'The answer has a presigned URL. It lets Mia send exactly these bytes to object storage, for 15 minutes.' };
    if (!this.up('objects')) { yield { from: 'mia', to: 'objects', text: '3 MB', kind: 'bad', say: `Object storage does not answer. The row of photo ${n} stays "waiting".` }; return; }
    this.objects.set(`o/${n}`, this.now);
    yield { from: 'mia', to: 'objects', text: '3 MB', say: `The original goes straight to object storage, as o/${n}. The API servers never carry these bytes.` };
    yield { from: 'mia', to: 'api', text: 'complete', say: `POST /v1/photos/${n}/complete: the bytes are there.` };
    yield { from: 'api', to: 'objects', text: 'there?', say: 'The API server does not just believe it. It checks that the object is there.' };
    p.state = 'processing';
    const job = { kind: 'make', n, due: this.now, tries: 0 };
    this.jobs.push(job);
    yield { from: 'api', to: 'db', text: 'COMMIT', say: 'One transaction: the state becomes "processing", and a job for the makers is added.' };
    yield { from: 'api', to: 'mia', text: '202', kind: 'ok', say: '202, processing. Mia does not wait for the resizing.' };
    if (!this.up('makers')) { yield { at: 'db', kind: 'bad', say: `No maker is running. The job waits in the queue, and photo ${n} stays "processing".` }; return; }
    yield* this.build(job);
  }

  *no503(from, to, then) {
    yield { from, to: 'db', text: 'query', kind: 'bad', say: 'The database does not answer.' };
    yield { from, to, text: '503', kind: 'bad', say: `503. ${then}` };
  }

  /** Is the maker that starts now a slow one? Only the first try of a job is. */
  slowness(tries = 0) {
    if (this.pending || tries) return '';
    const slow = this.once || (['slow', 'crash'].includes(this.fault) ? this.fault : '');
    this.once = '';
    return slow;
  }

  *build(job) {
    const p = this.photos[job.n - 1], n = job.n;
    yield { from: 'makers', to: 'db', text: 'take job', say: `A maker takes the job for photo ${n}, with a lease of 2 minutes.` };
    if (p.state !== 'processing') {
      this.jobs.splice(this.jobs.indexOf(job), 1);
      yield { at: 'makers', say: `The row of photo ${n} says "${p.state}", so there is nothing to make. The job is removed.` };
      return;
    }
    const slow = this.slowness(job.tries++);
    job.due = this.now + LEASE;
    yield { from: 'makers', to: 'objects', text: 'original?', say: 'It asks for the original.' };
    yield { from: 'objects', to: 'makers', text: '3 MB', say: 'Before decoding, the maker checks the real type and the number of pixels. Then it turns the picture upright and drops the metadata, with the place where it was taken.' };
    const work = { type: 'make', n, sizes: ['thumb', 'small'], job };
    if (!slow) { yield* this.store(work); return; }
    this.pending = { ...work, crash: slow === 'crash' };
    yield { at: 'makers', kind: 'bad', say: `This maker is slow. It has the original in memory and is still resizing, so photo ${n} stays "processing".` };
  }

  /** The end of a maker's work: store, then read the row again. */
  *store({ n, sizes, job, crash }) {
    const p = this.photos[n - 1], what = sizes.join(' and ');
    if (!this.up('objects')) {
      if (job) job.due = this.now + LEASE;
      yield { from: 'makers', to: 'objects', text: what, kind: 'bad', say: `Object storage does not answer, so the maker cannot store ${what}.` };
      return;
    }
    sizes.forEach(s => this.objects.set(keyOf(n, s), this.now));
    yield { from: 'makers', to: 'objects', text: what, say: `The maker stores ${what} of photo ${n} as WebP.` };
    if (crash) {
      if (job) job.due = this.now + LEASE;
      yield { at: 'makers', kind: 'bad', say: `This maker crashes now, before it reads the row again. ${p.state === 'deleted' ? `Photo ${n} is deleted, and its files are back in storage. The second pass of the worker must find them.` : job ? 'Another maker takes the job when the lease of 2 minutes ends.' : 'The files are stored all the same.'}` };
      return;
    }
    if (!this.up('db')) {
      if (job) job.due = this.now + LEASE;
      yield { from: 'makers', to: 'db', text: 'row?', kind: 'bad', say: 'The database does not answer, so the maker cannot read the row again.' };
      return;
    }
    if (p.state === 'deleted') {
      if (job) this.jobs.splice(this.jobs.indexOf(job), 1);
      yield { from: 'makers', to: 'db', text: 'row?', kind: 'bad', say: `The maker reads the row again: photo ${n} has been deleted in the meantime.` };
      sizes.forEach(s => this.objects.delete(keyOf(n, s)));
      yield { from: 'makers', to: 'objects', text: 'delete', say: 'So it destroys what it has just stored.' };
      return;
    }
    if (!job) { yield { from: 'makers', to: 'db', text: 'row?', say: `The maker reads the row again: photo ${n} is not deleted, so the file stays.` }; return; }
    p.state = 'ready';
    this.jobs.splice(this.jobs.indexOf(job), 1);
    yield { from: 'makers', to: 'db', text: 'ready', kind: 'ok', say: `The maker reads the row again: photo ${n} is not deleted. The row gets the width, the height, a placeholder of about 30 bytes and the state "ready".` };
  }

  /** What was slow finishes. */
  *arrive(type) {
    const work = this.pending;
    if (!work || (type && work.type !== type)) return;
    this.pending = null;
    if (work.type === 'make') {
      yield { at: 'makers', say: `The slow maker is done with photo ${work.n}.` };
      yield* this.store(work);
      return;
    }
    const { url, copy, n } = work, deleted = this.photos[n - 1].state === 'deleted';
    this.edge.set(url, copy);
    yield { from: 'img', to: 'edge', text: '200', say: deleted ? `The slow answer arrives now. It left before photo ${n} was deleted, and the edge cannot know that. The edge stores it.` : 'The slow answer arrives, and the edge stores it.' };
    yield* this.give(url, copy);
  }

  // ---- looking ----
  *look() { yield* this.view('small'); }
  *large() { yield* this.view('large'); }
  *clear() {
    yield* this.arrive('answer');
    this.browser.clear();
    yield { at: 'sam', say: 'Sam empties the browser cache. Sam is now like a new visitor.' };
    yield* this.view('small');
  }

  *view(size) {
    this.now += ACT;
    yield* this.arrive('answer');
    const p = this.photo;
    if (!p) { yield { at: 'sam', say: 'There is no photo yet. Press "Mia uploads" first.' }; return; }
    const n = p.n, url = `${n}/${size}`;
    const direct = 'Sam also has the address of the picture, and asks for that.';
    if (!this.up('api')) yield { from: 'sam', to: 'api', text: `photo ${n}?`, kind: 'bad', say: `No answer from the API servers, so no page data. ${direct}` };
    else {
      yield { from: 'sam', to: 'api', text: `photo ${n}?`, say: `Sam opens the page of photo ${n}${size === 'large' ? ' and asks for the large picture' : ''}. The page first asks for the data of the photo.` };
      if (!this.up('db')) { yield* this.no503('api', 'sam', `No page data. ${direct}`); }
      else {
        yield { from: 'api', to: 'db', text: 'read', say: `The row of photo ${n} is read.` };
        if (p.state === 'removed') { yield { from: 'api', to: 'sam', text: '404', kind: 'bad', say: `404. There is no photo ${n}: its upload never finished, and the row was removed.` }; return; }
        if (p.state === 'waiting') { yield { from: 'api', to: 'sam', text: 'waiting', say: `State "waiting": photo ${n} has not arrived. The page has nothing to show.` }; return; }
        if (p.state === 'processing') { yield { from: 'api', to: 'sam', text: 'processing', say: `Sam's page says "being prepared". The address of the picture would give 404, marked no-store, so no cache keeps that answer.` }; return; }
        if (p.state === 'deleted') yield { from: 'api', to: 'sam', text: '410', kind: 'bad', say: `410, photo ${n} is deleted. ${direct}` };
        else {
          const have = this.fresh(this.browser.get(url));
          yield { from: 'api', to: 'sam', text: 'ready', kind: 'ok', say: `200, "ready": size, addresses and the placeholder.${have ? '' : ' Sam first sees the placeholder, a blurred picture in a box of the right shape.'}` };
        }
      }
    }
    yield* this.fetch(url);
  }

  /** The picture at /p/{n}/{size}.webp, from the nearest place that may give it. */
  *fetch(url) {
    const [n, size] = url.split('/'), mine = this.browser.get(url), deleted = this.photo.state === 'deleted';
    if (this.fresh(mine)) {
      yield { at: 'sam', shows: +n, kind: deleted ? 'bad' : 'ok', say: `Sam sees the ${size} picture from the copy in their own browser. No request for the picture leaves the phone. The copy is ${mins(this.age(mine))} old.${deleted ? ` Photo ${n} is deleted, and nobody can reach into this browser: the copy ends by itself in ${mins(mine.maxAge - this.age(mine) + 59)} or less.` : ''}` };
      return;
    }
    const old = mine ? 'Sam\'s own copy is too old to use without asking. ' : '';
    if (!this.up('edge')) { yield { from: 'sam', to: 'edge', text: `${size}?`, kind: 'bad', say: `${old}The CDN does not answer, so Sam gets no picture.` }; return; }
    yield { from: 'sam', to: 'edge', text: `${size}?`, say: `${old}GET /p/${n}/${size}.webp goes to the nearest edge${mine ? ', with the ETag of the old copy' : ''}.` };
    const copy = this.edge.get(url);
    if (this.fresh(copy)) {
      if (copy.status !== 200) { yield { from: 'edge', to: 'sam', text: copy.status, kind: 'bad', say: `The edge answers ${copy.status} from what it stored ${mins(this.age(copy))} ago. It keeps such an answer for 60 seconds.` }; return; }
      yield* this.give(url, copy, `The edge has a copy, ${mins(this.age(copy))} old. The image servers hear nothing.`);
      return;
    }
    yield* this.origin(url, copy);
  }

  /** The edge hands its copy to the browser. */
  *give(url, copy, why = '') {
    const [id, size] = url.split('/'), n = +id;
    const same = this.browser.get(url)?.etag === copy.etag;
    const seen = copy.etag === url ? `Sam sees the ${size} picture.` : `Sam sees the small picture, stretched, in place of the ${size} one.`;
    const deleted = this.photos[n - 1].state === 'deleted';
    this.browser.set(url, { ...copy });
    yield { from: 'edge', to: 'sam', text: same ? '304' : '200', shows: n, kind: deleted ? 'bad' : 'ok', say: `${why ? `${why} ` : ''}${same ? '304, no bytes: Sam\'s browser may use its copy again.' : seen}${deleted ? ` But photo ${n} is deleted.` : ''}` };
  }

  *origin(url, stored) {
    const [n, size] = url.split('/'), p = this.photos[n - 1];
    const copy = stored?.status === 200 ? stored : null;   // a stored 404 or 410 has no ETag
    const have = copy ? `The copy in the edge is ${mins(this.age(copy))} old, so the edge must ask again. ` : 'The edge has no copy. ';
    if (!this.up('img')) {
      yield { from: 'edge', to: 'img', text: `${size}?`, kind: 'bad', say: `${have}The image servers do not answer.` };
      yield* this.fail(url, copy);
      return;
    }
    yield { from: 'edge', to: 'img', text: copy ? 'changed?' : `${size}?`, say: `${have}It asks the image servers${copy ? ', with the ETag' : ''}.` };
    if (!this.up('db')) { yield* this.no503('img', 'edge', 'Without the row, the image server serves nothing.'); yield* this.fail(url, copy); return; }
    yield { from: 'img', to: 'db', text: 'row?', say: `First the row of photo ${n}, on every request.` };
    if (p.state !== 'ready') {
      const gone = p.state === 'deleted', code = gone ? '410' : '404';
      const stored = { status: +code, born: this.now, maxAge: p.state === 'processing' || p.state === 'waiting' ? 0 : GONE };
      this.browser.delete(url);
      if (stored.maxAge) this.edge.set(url, stored); else this.edge.delete(url);
      yield { from: 'img', to: 'edge', text: code, kind: 'bad', say: `${code}: the photo is ${gone ? 'deleted' : p.state === 'removed' ? 'unknown' : 'not ready'}. ${stored.maxAge ? 'The edge may keep this answer for 60 seconds, and throws away any picture it had.' : 'The answer is marked no-store.'}` };
      yield { from: 'edge', to: 'sam', text: code, kind: 'bad', say: gone ? 'Sam gets no picture: it is gone.' : 'Sam gets no picture.' };
      return;
    }
    if (copy?.etag === url) {
      copy.born = this.now;
      yield { from: 'img', to: 'edge', text: '304', kind: 'ok', say: '304, no bytes. A file never changes, so its ETag follows from its name, and object storage is not even asked. The copy is good for 30 minutes again.' };
      yield* this.give(url, copy);
      return;
    }
    const key = keyOf(n, size);
    if (!this.up('objects')) {
      yield { from: 'img', to: 'objects', text: size, kind: 'bad', say: 'Object storage does not answer.' };
      yield { from: 'img', to: 'edge', text: '503', kind: 'bad', say: '503 from the image server.' };
      yield* this.fail(url, copy);
      return;
    }
    yield { from: 'img', to: 'objects', text: `${size}?`, say: `The image server asks object storage for ${key}.webp.` };
    if (!this.objects.has(key)) {
      yield { from: 'objects', to: 'img', text: 'none', say: `There is no ${size} file for photo ${n}. It is made only when somebody asks for it.` };
      if (!this.up('makers')) { yield* this.small(url, { from: 'img', to: 'makers', text: size, kind: 'bad', say: 'No maker answers.' }); return; }
      if (this.pending?.type === 'make' && this.pending.n === p.n) { yield* this.small(url, { from: 'img', to: 'makers', text: size, say: 'The maker for this photo is still busy with it. The image server does not wait.' }); return; }
      const slow = this.slowness(), work = { type: 'make', n: p.n, sizes: [size] };
      if (slow) {
        this.pending = { ...work, crash: slow === 'crash' };
        yield* this.small(url, { from: 'img', to: 'makers', text: size, say: 'This maker is slow. The image server does not wait for it.' });
        return;
      }
      yield { from: 'img', to: 'makers', text: size, say: `Make ${size} for photo ${n}. All requests for one photo go to one maker, so it is made once.` };
      yield { from: 'makers', to: 'objects', text: 'original?', say: 'The maker asks for the original.' };
      yield { from: 'objects', to: 'makers', text: '3 MB', say: 'It checks the file and decodes it.' };
      yield* this.store(work);
      yield { from: 'makers', to: 'img', text: 'done', kind: 'ok', say: 'The first visitor has waited for this. The next one will not.' };
      yield { from: 'img', to: 'objects', text: `${size}?`, say: 'The image server asks again.' };
    }
    yield { from: 'objects', to: 'img', text: 'bytes', say: 'The bytes of the file come back.' };
    const answer = { status: 200, etag: url, born: this.now, maxAge: FRESH, stale: true };
    if (this.fault === 'late' && !this.pending) {
      this.pending = { type: 'answer', n: p.n, url, copy: answer };
      yield { at: 'img', kind: 'bad', say: 'The 200 leaves the image server, but it is very slow on its way to the edge. Sam waits.' };
      return;
    }
    this.edge.set(url, answer);
    yield { from: 'img', to: 'edge', text: '200', say: '200, max-age=1800 and stale-if-error=1200: fresh for 30 minutes, and 20 more only if the origin fails. The edge stores it.' };
    yield* this.give(url, answer);
  }

  /** The small file in place of a large one that cannot be had now. */
  *small(url, asked) {
    const [n, size] = url.split('/');
    yield asked;
    yield { from: 'img', to: 'objects', text: 'small?', say: `In place of ${size}, the image server takes the small file.` };
    yield { from: 'objects', to: 'img', text: 'bytes', say: 'The small file comes back.' };
    const copy = { status: 200, etag: `${n}/small`, born: this.now, maxAge: SHORT, stale: false };
    this.edge.set(url, copy);
    yield { from: 'img', to: 'edge', text: 'small', say: `The small picture answers the address of ${size}, with max-age=10. In 10 seconds it can be asked again.` };
    yield* this.give(url, copy);
  }

  /** The origin has failed. An edge may use an old picture for 20 minutes past its 30. */
  *fail(url, copy) {
    const n = +url.split('/')[0];
    if (copy?.stale && this.age(copy) < FRESH + STALE) {
      const deleted = this.photos[n - 1].state === 'deleted';
      this.browser.set(url, { ...copy });
      yield { from: 'edge', to: 'sam', text: '200 old', shows: n, kind: deleted ? 'bad' : 'ok', say: `stale-if-error: the edge gives its old copy, ${mins(this.age(copy))} old, rather than an error. It may do so until the copy is 50 minutes old.${deleted ? ` Photo ${n} is deleted.` : ''}` };
      return;
    }
    yield { from: 'edge', to: 'sam', text: 'error', kind: 'bad', say: `The edge has no copy that it may use, so Sam gets an error. Better no picture than a deleted one.` };
  }

  // ---- deleting ----
  *remove() {
    this.now += ACT;
    const p = this.photo;
    if (!p || p.state === 'removed') { yield { at: 'mia', say: 'There is no photo to delete.' }; return; }
    const n = p.n;
    if (!this.up('api')) yield { from: 'mia', to: 'api', text: 'DELETE', kind: 'bad', say: `No answer from the API servers, so this delete of photo ${n} does nothing. Mia must try again.` };
    else {
      yield { from: 'mia', to: 'api', text: 'DELETE', say: `DELETE /v1/photos/${n}.` };
      if (!this.up('db')) yield* this.no503('api', 'mia', `This delete of photo ${n} does nothing. Mia must try again.`);
      else if (p.state === 'deleted') {
        yield { from: 'api', to: 'db', text: 'read', say: `The row of photo ${n} says "deleted" already.` };
        yield { from: 'api', to: 'mia', text: '204', kind: 'ok', say: '204 again. Repeating a delete is harmless.' };
      } else {
        p.state = 'deleted';
        p.deletedAt = this.now;
        this.jobs.push({ kind: 'destroy', n, pass: 1, due: this.now });
        yield { from: 'api', to: 'db', text: 'COMMIT', say: `One transaction: photo ${n} becomes "deleted", and a job for the worker is added. From now on the image servers answer 410.` };
        yield { from: 'api', to: 'mia', text: '204', kind: 'ok', say: `204 at ${clock(this.now)}. Copies may still be around. Downloads and screenshots are out of anybody's reach.` };
        if (!this.up('worker')) yield { at: 'db', kind: 'bad', say: 'The worker is stopped, so the job waits. The files stay, but the image servers refuse them.' };
        else if (!this.up('objects')) yield { from: 'worker', to: 'objects', text: 'list', kind: 'bad', say: 'Object storage does not answer, so the job waits. The image servers refuse the files all the same.' };
        else yield* this.run();
      }
    }
    yield* this.arrive();
  }

  *destroy(job) {
    const n = job.n, second = job.pass === 2;
    yield { from: 'worker', to: 'db', text: 'take job', say: second ? `15 minutes are over. The worker takes the second pass for photo ${n}.` : `The worker takes the job for photo ${n}.` };
    const keys = this.keys(n);
    yield { from: 'worker', to: 'objects', text: 'list', say: `It lists the files of photo ${n}: ${keys.length ? count(keys.length, 'object') : 'none'}.` };
    if (keys.length) {
      keys.forEach(k => this.objects.delete(k));
      yield { from: 'worker', to: 'objects', text: `delete ${keys.length}`, say: `${second ? 'The second pass finds files that were stored after the first one. It destroys them.' : keys.length === 1 ? 'That file is destroyed.' : 'These files are destroyed.'}` };
    }
    if (!this.up('edge')) { yield { from: 'worker', to: 'edge', text: 'purge', kind: 'bad', say: 'The CDN does not answer the purge. The job stays, and is tried again.' }; return; }
    if (this.fault === 'purge') yield { from: 'worker', to: 'edge', text: 'purge', kind: 'bad', say: `Purge /p/${n}/*: the CDN says yes, but the purge never reaches this edge. A copy there now ends only by its age.` };
    else {
      const had = [...this.edge].filter(([url, c]) => url.startsWith(`${n}/`) && c.status === 200).length;
      for (const url of [...this.edge.keys()]) if (url.startsWith(`${n}/`)) this.edge.delete(url);
      yield { from: 'worker', to: 'edge', text: 'purge', say: `Purge /p/${n}/*. ${had ? `The edge throws away ${had === 1 ? 'its picture' : `its ${had} pictures`} of photo ${n}.` : `The edge had no picture of photo ${n}.`}` };
    }
    if (second) {
      this.jobs.splice(this.jobs.indexOf(job), 1);
      yield { from: 'worker', to: 'db', text: 'done', kind: 'ok', say: `The job is finished. The row of photo ${n} stays, marked "deleted".` };
    } else {
      job.pass = 2;
      job.due = this.now + AGAIN;
      yield { from: 'worker', to: 'db', text: 'again later', say: 'The worker adds a second pass, due in 15 minutes, for anything that arrives late.' };
    }
  }

  // ---- time ----
  *ten() { yield* this.pass(600, '10 minutes pass'); }
  *thirty() { yield* this.pass(1800, '30 minutes pass'); }
  *days() { yield* this.pass(LIFE, '90 days pass'); }

  *pass(seconds, words) {
    yield* this.arrive();
    this.now += seconds;
    for (const [url, c] of this.edge) if (this.age(c) >= (c.stale ? FRESH + STALE : c.maxAge)) this.edge.delete(url);
    for (const [url, c] of this.browser) if (this.age(c) >= DAY) this.browser.delete(url);
    const copy = (c, where) => `${where} is ${mins(this.age(c))} old, ${this.fresh(c) ? `fresh for ${left(c.maxAge - this.age(c))}` : 'too old to use without asking'}`;
    const n = this.photo?.n, url = `${n}/small`;
    const notes = [this.browser.get(url)?.status === 200 && copy(this.browser.get(url), 'the one in Sam\'s browser'), this.edge.get(url)?.status === 200 && copy(this.edge.get(url), 'the one in the edge')].filter(Boolean);
    yield { at: 'sam', say: `${words}. It is ${clock(this.now)}.${notes.length ? ` Of the small picture of photo ${n}, ${notes.join(', and ')}.` : ''}` };
    const old = [...this.objects].filter(([k, at]) => k.startsWith('d/') && this.now - at >= LIFE).map(([k]) => k);
    if (old.length && this.up('objects')) {
      old.forEach(k => this.objects.delete(k));
      yield { at: 'objects', say: `A lifecycle rule on d/ removes ${count(old.length, 'large file')} made 90 days ago or more. It is made again if somebody asks. Thumb, small and the original stay.` };
    }
    yield* this.run();
    for (const p of this.photos) {
      if (p.state !== 'waiting' || this.now - p.at < DAY || !this.up('worker') || !this.up('db')) continue;
      p.state = 'removed';
      yield { from: 'worker', to: 'db', text: 'remove row', say: `Photo ${p.n} has waited for its bytes for more than a day. The worker removes the row.` };
    }
  }

  // ---- only in the story of Step ----
  *busy() {
    this.once = 'crash';
    yield { at: 'mia', say: 'For the next photo something goes wrong: its maker will be slow, and will crash before its last check.' };
  }
}

const FAULTS = [['', 'Nothing'], ['slow', 'Slow maker'], ['crash', 'Slow maker crashes'], ['late', 'Slow answer to edge'], ['purge', 'Purge is lost']];

class ImageHostingTour extends Tour {
  heading = 'The finished design, at work';
  intro = 'Press Step to follow a story, hop by hop. Or upload, look and delete yourself, let time pass, and stop a part to see what still works.';
  World = ImageHost;
  cards = [
    ['mia', 'Mia', 'uploads', null], ['api', 'API servers', 'no photo bytes', 'Stop'], ['db', 'PostgreSQL', 'rows and jobs', 'Stop'],
    ['objects', 'Object storage', 'the files', 'Stop'], ['makers', 'Makers', 'resize', 'Stop'], ['worker', 'Worker', 'destroys', 'Stop'],
    ['sam', 'Sam', 'visits', null], ['edge', 'CDN edge', 'copies, near Sam', 'Stop CDN'], ['img', 'Image servers', 'the origin', 'Stop'],
  ];
  wires = [['mia', 'api'], ['api', 'db'], ['mia', 'objects'], ['api', 'objects'], ['sam', 'api'], ['sam', 'edge'], ['edge', 'img'], ['img', 'db'], ['img', 'objects'], ['img', 'makers'], ['makers', 'objects'], ['makers', 'db'], ['worker', 'db'], ['worker', 'objects'], ['worker', 'edge']];
  actions = [['upload', 'Mia uploads'], ['look', 'Sam looks'], ['clear', 'Sam, empty cache'], ['large', 'Sam opens large'], ['remove', 'Mia deletes'], ['ten', '10 min pass'], ['thirty', '30 min pass'], ['days', '90 days pass']];
  script = ['upload', 'look', 'look', 'large', 'remove', 'look', 'thirty', 'look', 'busy', 'upload', 'look', 'remove', 'ten', 'ten'];

  controls() {
    this.time = h('p', { class: 'viz-label' });
    return [...super.controls(), this.choice('What goes wrong', FAULTS, '', v => { this.fault = v; this.setup(); }), this.time];
  }
  setup() { this.world.fault = this.fault ?? ''; }

  /** A part that comes back takes the jobs that wait. */
  flip(id) {
    if (this.story) return;
    super.flip(id);
    const then = this.world.after(id);
    if (then) this.run(then);
  }

  holds(w) {
    const p = w.photo, age = c => `${Math.floor(w.age(c) / 60)} min`;
    const copy = map => {
      const all = ['small', 'large'].map(s => [s, map.get(`${p?.n}/${s}`)]).filter(([, c]) => c?.status === 200 && (w.fresh(c) || c.stale));
      return all.length ? all.map(([s, c]) => `${s} ${age(c)}${w.fresh(c) ? '' : ', old'}`).join(' · ') : 'No copy';
    };
    const kept = p ? w.keys(p.n).map(k => k.startsWith('o/') ? 'original' : k.split('/')[2]) : [];
    const make = w.jobs.filter(j => j.kind === 'make').length, destroy = w.jobs.find(j => j.kind === 'destroy');
    return {
      mia: !p || p.state === 'removed' ? 'No photo yet' : p.state === 'deleted' ? `Photo ${p.n} deleted` : `Sees photo ${p.n}`,
      api: 'Keep nothing',
      db: p ? `Photo ${p.n}: ${p.state}` : 'No rows',
      sam: copy(w.browser), edge: copy(w.edge),
      img: 'Keep nothing',
      objects: kept.length ? kept.join(', ') : p ? `Nothing of photo ${p.n}` : 'Empty',
      makers: w.pending?.type === 'make' ? 'One is slow' : make ? `${count(make, 'job')} waiting` : 'Free',
      worker: !destroy ? 'No job' : destroy.due > w.now ? `2nd pass in ${Math.ceil((destroy.due - w.now) / 60)} min` : `${count(w.jobs.filter(j => j.kind === 'destroy').length, 'job')} waiting`,
    };
  }

  render() {
    super.render();
    if (this.time) this.time.textContent = `Time: ${clock(this.world.now)}`;
  }
}
define('tour-image-hosting', ImageHostingTour);
