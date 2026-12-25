"""The job store and the worker's decisions. All your work is here.

It runs as given, with one worker and no failures. Follow the steps
in README.md. The TODO comments mark the places."""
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

    def enqueue(self, kind, payload, key=None):
        # TODO step 6: refuse with QueueFull when there is no room.
        key = key or "auto-" + uuid.uuid4().hex[:12]
        now = self.clock()
        job_id = self.con.execute(
            "INSERT INTO jobs (kind, payload, key, run_at, queued_at)"
            " VALUES (?, ?, ?, ?, ?)",
            (kind, json.dumps(payload), key, now, now)).lastrowid
        note(self.con, job_id, now, 0, "accepted")
        return job_id

    def claim(self, worker):
        # TODO step 1: nothing here stops a second worker from taking
        #      the same job. Claim atomically and set a lease.
        # TODO step 2: take a running job whose lease has ended.
        # TODO step 3: leave a job alone until its run_at.
        # TODO step 4: give up on a job that was claimed too often.
        # TODO step 6: respect self.max_running.
        row = self.con.execute(
            "SELECT * FROM jobs WHERE state = 'ready'"
            " ORDER BY run_at, id LIMIT 1").fetchone()
        return None if row is None else Job.from_row(row)

    def complete(self, job):
        """True if the job is now done."""
        # TODO step 2: refuse a worker that no longer holds the job.
        self.con.execute(
            "UPDATE jobs SET state = 'done' WHERE id = ?", (job.id,))
        note(self.con, job.id, self.clock(), job.attempts, "done")
        return True

    def backoff(self, attempt):
        """Seconds to wait after failed attempt number `attempt`."""
        # TODO step 3: exponential, capped, with jitter from self.rng.
        return 0

    def fail(self, job, reason, retry):
        """Returns 'retry', 'dead' or 'lost'."""
        # TODO step 3: retry later, or give up.
        # TODO step 4: give up after self.max_attempts.
        return "retry"

    def redrive(self, job_id):
        """Put a dead job back. True if there was such a job."""
        # TODO step 4
        return False

    def apply_once(self, key, effect):
        """Run effect(con) unless this key has been used."""
        # TODO step 5: record the key in done_keys together with
        #      the effect.
        effect(self.con)
        return True

    def stats(self):
        states = ("ready", "running", "done", "dead")
        counts = dict.fromkeys(states, 0)
        for state, count in self.con.execute(
                "SELECT state, count(*) FROM jobs GROUP BY state"):
            counts[state] = count
        # TODO step 6: the age of the oldest job not yet finished.
        counts["oldest_age"] = None
        return counts


def perform(store, mail, job):
    """Do the work of one job. Raise an error if it did not work."""
    data = job.payload
    if job.kind == "email":
        # TODO step 5: what happens if this job runs twice?
        mail.send(data["to"], data["text"])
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
    # TODO step 3: an error now stops the whole worker. Catch it and
    #      call store.fail.
    perform(store, mail, job)
    return "done" if store.complete(job) else "lost"


def open_store(**options):
    os.makedirs(db.DATA, exist_ok=True)
    return JobStore(os.path.join(db.DATA, "jobs.db"), **options)
