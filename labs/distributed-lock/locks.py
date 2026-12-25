"""A lock service and a store: the starting point of the lab.

It already runs, and says yes to everyone.
Work through the TODO comments, one step at a time.

python demo.py            watch your version at work
python test_locks.py      test it
"""
import os
import threading
import time
from collections import namedtuple
from pathlib import Path

# What a client gets with a lock. The token is 0 until step 4.
Grant = namedtuple("Grant", "name owner token ttl")


class StaleToken(Exception):
    """The store has seen a newer token than this one."""


def load_number(path):
    """The number in the file, or 0 when there is no file yet.

    Raises ValueError if the file holds anything else.
    """
    try:
        return int(Path(path).read_text())
    except FileNotFoundError:
        return 0


def save_number(path, number):
    """Returns only when the number is on disk.

    It writes a new file and renames it over the old one. A crash
    leaves the old number or the new one, never half of one.
    """
    path = Path(path)
    draft = path.with_name(path.name + ".tmp")
    with open(draft, "w") as file:
        file.write(str(number))
        file.flush()
        os.fsync(file.fileno())
    os.replace(draft, path)
    if os.name == "posix":          # make the rename durable too
        folder = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(folder)
        finally:
            os.close(folder)


class LockService:
    """Decides who holds each lock. Many threads call it at once.

    path:  where to keep the last token (step 6), or None
    clock: a function that returns seconds. Always use self.clock(),
           so that the tests can move time by hand.
    """

    def __init__(self, path=None, clock=time.monotonic):
        self.path = path
        self.clock = clock
        self.guard = threading.Lock()
        self.held = {}              # name -> what you need to know
        self.last_token = 0
        # TODO step 6: if there is a path, start from load_number.

    def acquire(self, name, owner, ttl):
        """A Grant, or None if someone else has the lock."""
        # TODO step 1: refuse when the lock is taken. Look at
        #   self.held and change it inside one "with self.guard:".
        # TODO step 2: a lock whose time is over is free again.
        # TODO step 4: give each grant a new, larger token.
        # TODO step 6: save the token before you return it.
        self.held[name] = owner
        return Grant(name, owner, self.last_token, ttl)

    def renew(self, name, owner, ttl):
        """Restarts the time. False if the lock is no longer yours."""
        # TODO step 2: only if the lease has not run out.
        # TODO step 3: only for the owner.
        return True

    def release(self, name, owner):
        """Frees the lock. False if it was no longer yours."""
        # TODO step 1: free it, and protect self.held.
        # TODO step 3: only for the owner, and only in time.
        return True


class Store:
    """Keeps values. It has never heard of the lock service."""

    def __init__(self):
        self.guard = threading.Lock()
        self.values = {}            # key -> value
        self.highest = {}           # key -> highest token seen

    def read(self, key, token):
        # TODO step 5: check the token, as in write. Remember it.
        return self.values.get(key, 0)

    def write(self, key, value, token):
        # TODO step 5: raise StaleToken if the token is older than the
        #   highest one seen for this key. Else remember the token
        #   and store the value, all inside one "with self.guard:".
        self.values[key] = value
