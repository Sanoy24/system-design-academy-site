"""A lock service and a store: one possible solution.

python demo.py --solution
python test_locks.py --solution
"""
import os
import threading
import time
from collections import namedtuple
from pathlib import Path

# What a client gets with a lock.
Grant = namedtuple("Grant", "name owner token ttl")
# What the service remembers about a lock.
Lease = namedtuple("Lease", "owner expires")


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

    path:  where to keep the last token, or None
    clock: a function that returns seconds
    """

    def __init__(self, path=None, clock=time.monotonic):
        self.path = path
        self.clock = clock
        self.guard = threading.Lock()
        self.held = {}              # name -> Lease
        # A damaged file raises here. That is better than starting
        # again at 1 and giving out tokens a second time.
        self.last_token = load_number(path) if path else 0

    def current(self, name):
        """The lease in force, or None. Call it with the guard held."""
        lease = self.held.get(name)
        if lease and self.clock() < lease.expires:
            return lease
        return None

    def acquire(self, name, owner, ttl):
        """A Grant, or None if someone else has the lock."""
        with self.guard:
            if self.current(name):
                return None
            token = self.last_token + 1
            if self.path:
                save_number(self.path, token)   # first the disk
            self.last_token = token
            self.held[name] = Lease(owner, self.clock() + ttl)
            return Grant(name, owner, token, ttl)

    def renew(self, name, owner, ttl):
        """Restarts the time. False if the lock is no longer yours."""
        with self.guard:
            lease = self.current(name)
            if lease is None or lease.owner != owner:
                return False
            self.held[name] = Lease(owner, self.clock() + ttl)
            return True

    def release(self, name, owner):
        """Frees the lock. False if it was no longer yours."""
        with self.guard:
            lease = self.current(name)
            if lease is None or lease.owner != owner:
                return False
            del self.held[name]
            return True


class Store:
    """Keeps values. It has never heard of the lock service."""

    def __init__(self):
        self.guard = threading.Lock()
        self.values = {}            # key -> value
        self.highest = {}           # key -> highest token seen

    def check(self, key, token):
        """Call it with the guard held."""
        highest = self.highest.get(key, 0)
        if token < highest:
            raise StaleToken(f"token {token} is older than {highest}")
        self.highest[key] = token

    def read(self, key, token):
        with self.guard:
            self.check(key, token)
            return self.values.get(key, 0)

    def write(self, key, value, token):
        with self.guard:
            self.check(key, token)
            self.values[key] = value
