"""The database that the workers share. Ready made."""
import json
import os
import sqlite3
import time
from dataclasses import dataclass

# The folder for jobs.db and mail.db.
DATA = os.environ.get("JOBS_DIR", "data")

SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    id          INTEGER PRIMARY KEY,
    kind        TEXT    NOT NULL,      -- email, points or export
    payload     TEXT    NOT NULL,      -- JSON
    key         TEXT    NOT NULL,      -- idempotency key
    state       TEXT    NOT NULL DEFAULT 'ready'
                CHECK (state IN ('ready', 'running', 'done', 'dead')),
    attempts    INTEGER NOT NULL DEFAULT 0,
    token       INTEGER NOT NULL DEFAULT 0,  -- goes up, never down
    run_at      REAL    NOT NULL,      -- not before this time
    queued_at   REAL    NOT NULL,      -- accepted or redriven
    lease_until REAL,                  -- set while running
    last_error  TEXT
);
CREATE TABLE IF NOT EXISTS history (
    id      INTEGER PRIMARY KEY,
    job_id  INTEGER NOT NULL,
    at      REAL    NOT NULL,
    attempt INTEGER NOT NULL,
    event   TEXT    NOT NULL
);
CREATE TABLE IF NOT EXISTS done_keys (key TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS accounts (
    customer TEXT PRIMARY KEY,
    points   INTEGER NOT NULL
);
"""


@dataclass
class Job:
    """What a worker holds after it has claimed a job."""
    id: int
    kind: str
    payload: dict
    key: str
    attempts: int
    token: int

    @classmethod
    def from_row(cls, row):
        return cls(row["id"], row["kind"],
                   json.loads(row["payload"]), row["key"],
                   row["attempts"], row["token"])


def open_database(path, schema):
    """Open a SQLite file that several processes use at once.

    autocommit=True: Python starts no transaction by itself. Each
    statement commits alone, unless you run BEGIN yourself.
    timeout=5: wait up to 5 s for another writer to finish.
    """
    con = sqlite3.connect(path, timeout=5, autocommit=True)
    con.row_factory = sqlite3.Row
    for tries in range(100):
        try:
            # WAL: readers and the writer do not block each other.
            con.execute("PRAGMA journal_mode=WAL")
            con.execute("PRAGMA synchronous=FULL")
            con.executescript(schema)
            return con
        except sqlite3.OperationalError:
            # Another process is setting up the same new file.
            if tries == 99:
                con.close()
                raise
            time.sleep(0.05)


def note(con, job_id, at, attempt, event):
    """Add one line to the history of a job."""
    con.execute(
        "INSERT INTO history (job_id, at, attempt, event)"
        " VALUES (?, ?, ?, ?)", (job_id, at, attempt, event))
