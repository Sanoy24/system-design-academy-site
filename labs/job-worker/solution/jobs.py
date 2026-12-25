"""The job store and the worker's decisions: one possible answer."""
import json
import os
import random
import time
import uuid
from contextlib import contextmanager

import db
import targets
from db import Job, note
from targets import PermanentError, TemporaryError

LEASE = 5.0         # seconds a claimed job belongs to its worker
MAX_ATTEMPTS = 5    # claims before a job is dead-lettered
BASE = 1.0          # first backoff limit, in seconds
CAP = 5.0           # largest backoff limit, in seconds
CAPACITY = 10       # most jobs that are ready or running
MAX_RUNNING = 3     # most jobs running at once, over all workers


class QueueFull(Exception):
    """The queue has no room. The producer must slow down."""


class JobStore:
    def __init__(self, path, clock=time.time, rng=None,
                 lease=LEASE, max_attempts=MAX_ATTEMPTS, base=BASE,
                 cap=CAP, capacity=CAPACITY, max_running=MAX_RUNNING):
        self.con = db.open_database(path, db.SCHEMA)
        self.clock = clock
        self.rng = rng or random.Random()
        self.lease = lease
        self.max_attempts = max_attempts
        self.base = base
        self.cap = cap
        self.capacity = capacity
        self.max_running = max_running

    def close(self):
        self.con.close()

    @contextmanager
    def write(self):
        """One transaction that holds the write lock from the start,
        so nothing changes between what we read and what we write."""
        self.con.execute("BEGIN IMMEDIATE")
        try:
            yield self.con
        except BaseException:
            self.con.execute("ROLLBACK")
            raise
        self.con.execute("COMMIT")

    def depth(self, con):
        """Jobs that still need a worker: ready or running."""
        return con.execute(
            "SELECT count(*) FROM jobs"
            " WHERE state IN ('ready', 'running')").fetchone()[0]

    def enqueue(self, kind, payload, key=None):
        key = key or "auto-" + uuid.uuid4().hex[:12]
        with self.write() as con:
            depth = self.depth(con)
            if depth >= self.capacity:
                raise QueueFull(
                    f"queue is full ({depth} of {self.capacity})")
            now = self.clock()
            job_id = con.execute(
                "INSERT INTO jobs"
                " (kind, payload, key, run_at, queued_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (kind, json.dumps(payload), key, now, now)).lastrowid
            note(con, job_id, now, 0, "accepted")
        return job_id

    def claim(self, worker):
        with self.write() as con:
            now = self.clock()
            self.bury_abandoned(con, now)
            running = con.execute(
                "SELECT count(*) FROM jobs WHERE state = 'running'"
                " AND lease_until > ?", (now,)).fetchone()[0]
            if running >= self.max_running:
                return None
            row = con.execute(
                "SELECT * FROM jobs"
                " WHERE (state = 'ready' AND run_at <= ?)"
                " OR (state = 'running' AND lease_until <= ?)"
                " ORDER BY run_at, id LIMIT 1", (now, now)).fetchone()
            if row is None:
                return None
            if row["state"] == "running":
                note(con, row["id"], now, row["attempts"],
                     "lease ended")
            con.execute(
                "UPDATE jobs SET state = 'running',"
                " attempts = attempts + 1, token = token + 1,"
                " lease_until = ? WHERE id = ?",
                (now + self.lease, row["id"]))
            row = con.execute("SELECT * FROM jobs WHERE id = ?",
                              (row["id"],)).fetchone()
            note(con, row["id"], now, row["attempts"],
                 f"claimed by {worker}")
            return Job.from_row(row)

    def bury_abandoned(self, con, now):
        """A job whose last allowed attempt never reported back."""
        reason = "lease ended on the last attempt"
        rows = con.execute(
            "SELECT id, attempts FROM jobs WHERE state = 'running'"
            " AND lease_until <= ? AND attempts >= ?",
            (now, self.max_attempts)).fetchall()
        for row in rows:
            con.execute(
                "UPDATE jobs SET state = 'dead', lease_until = NULL,"
                " last_error = ? WHERE id = ?", (reason, row["id"]))
            note(con, row["id"], now, row["attempts"],
                 "dead: " + reason)

    def holds(self, con, job):
        """Is this claim still the newest claim of a running job?"""
        return con.execute(
            "SELECT 1 FROM jobs WHERE id = ? AND token = ?"
            " AND state = 'running'",
            (job.id, job.token)).fetchone() is not None

    def complete(self, job):
        with self.write() as con:
            if not self.holds(con, job):
                return False
            con.execute(
                "UPDATE jobs SET state = 'done', lease_until = NULL"
                " WHERE id = ?", (job.id,))
            note(con, job.id, self.clock(), job.attempts, "done")
        return True

    def backoff(self, attempt):
        """Full jitter: anywhere from 0 to the exponential limit."""
        limit = min(self.cap, self.base * 2 ** (attempt - 1))
        return self.rng.random() * limit

    def fail(self, job, reason, retry):
        """Returns 'retry', 'dead' or 'lost'."""
        with self.write() as con:
            if not self.holds(con, job):
                return "lost"
            now = self.clock()
            if retry and job.attempts < self.max_attempts:
                delay = self.backoff(job.attempts)
                con.execute(
                    "UPDATE jobs SET state = 'ready', run_at = ?,"
                    " lease_until = NULL, last_error = ?"
                    " WHERE id = ?", (now + delay, reason, job.id))
                note(con, job.id, now, job.attempts,
                     f"failed: {reason}; retry in {delay:.2f} s")
                return "retry"
            con.execute(
                "UPDATE jobs SET state = 'dead', lease_until = NULL,"
                " last_error = ? WHERE id = ?", (reason, job.id))
            note(con, job.id, now, job.attempts, "dead: " + reason)
            return "dead"

    def redrive(self, job_id):
        """Put a dead job back, with a fresh set of attempts."""
        with self.write() as con:
            row = con.execute(
                "SELECT 1 FROM jobs WHERE id = ? AND state = 'dead'",
                (job_id,)).fetchone()
            if row is None:
                return False
            if self.depth(con) >= self.capacity:
                raise QueueFull("queue is full, redrive later")
            now = self.clock()
            con.execute(
                "UPDATE jobs SET state = 'ready', attempts = 0,"
                " run_at = ?, queued_at = ? WHERE id = ?",
                (now, now, job_id))
            note(con, job_id, now, 0, "redriven")
        return True

    def apply_once(self, key, effect):
        """Run effect(con) unless this key has been used. The key and
        the effect are committed together, or not at all."""
        with self.write() as con:
            new = con.execute(
                "INSERT OR IGNORE INTO done_keys VALUES (?)",
                (key,)).rowcount
            if new:
                effect(con)
        return bool(new)

    def stats(self):
        states = ("ready", "running", "done", "dead")
        counts = dict.fromkeys(states, 0)
        for state, count in self.con.execute(
                "SELECT state, count(*) FROM jobs GROUP BY state"):
            counts[state] = count
        oldest = self.con.execute(
            "SELECT min(queued_at) FROM jobs"
            " WHERE state IN ('ready', 'running')").fetchone()[0]
        counts["oldest_age"] = (
            None if oldest is None else self.clock() - oldest)
        return counts


def perform(store, mail, job):
    """Do the work of one job. Raise an error if it did not work."""
    data = job.payload
    if job.kind == "email":
        mail.send(data["to"], data["text"], key=job.key)
    elif job.kind == "points":
        store.apply_once(job.key, lambda con: targets.add_points(
            con, data["customer"], data["points"]))
    elif job.kind == "export":
        targets.export()
    else:
        raise PermanentError(f"unknown kind of job: {job.kind}")


def handle(store, mail, job):
    """Do a claimed job and record the result.

    Returns 'done', 'retry', 'dead' or 'lost'."""
    try:
        perform(store, mail, job)
    except PermanentError as error:
        return store.fail(job, str(error), retry=False)
    except TemporaryError as error:
        return store.fail(job, str(error), retry=True)
    except Exception as error:
        # A bug or something unforeseen. Retry: attempts are limited.
        return store.fail(job, repr(error), retry=True)
    return "done" if store.complete(job) else "lost"


def open_store(**options):
    os.makedirs(db.DATA, exist_ok=True)
    return JobStore(os.path.join(db.DATA, "jobs.db"), **options)
