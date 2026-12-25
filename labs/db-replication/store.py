"""The data of one node: an append-only log, and the dictionary it builds.

Given to you complete. You do not need to change it.
"""
import json
from pathlib import Path


class Store:
    """Not thread safe: the node holds its lock while using it.

    Every change is an entry: {"position", "epoch", "key", "value"}.
    Positions are 1, 2, 3 and so on. With a path, entries are also
    written to a file and read back at the next start. The file is
    flushed to the operating system, not forced to disk (no fsync), so
    it survives a killed program but not a power cut.
    """

    def __init__(self, path=None):
        self.path = Path(path) if path else None
        self.entries = []
        self.data = {}
        self.epoch = 1
        self.file = None
        if self.path:
            if self.path.exists():
                text = self.path.read_text(encoding="utf-8")
                for line in text.splitlines():
                    self._load(json.loads(line))
            self.file = self.path.open("a", encoding="utf-8")

    def _load(self, record):
        if "position" in record:
            self.entries.append(record)
            self.data[record["key"]] = record["value"]
        self.epoch = max(self.epoch, record["epoch"])

    def _write(self, record):
        if self.file:
            self.file.write(json.dumps(record) + "\n")
            self.file.flush()

    @property
    def position(self):
        """The position of the last entry, 0 for an empty log."""
        return len(self.entries)

    def epoch_at(self, position):
        """The epoch of the entry at a position, 0 if there is none."""
        if 0 < position <= len(self.entries):
            return self.entries[position - 1]["epoch"]
        return 0

    def after(self, position, limit=100):
        """The entries that follow a position, oldest first."""
        return self.entries[position:position + limit]

    def add(self, key, value, epoch):
        """A new write: builds the next entry, appends and returns it."""
        entry = {"position": self.position + 1, "epoch": epoch,
                 "key": key, "value": value}
        self.append(entry)
        return entry

    def append(self, entry):
        """Appends an entry made here or received from a primary."""
        self._load(entry)
        self._write(entry)

    def set_epoch(self, epoch):
        self.epoch = max(self.epoch, epoch)
        self._write({"epoch": self.epoch})

    def clear(self):
        """Throws the whole log away. The epoch is kept."""
        self.entries, self.data = [], {}
        if self.file:
            self.file.close()
            self.file = self.path.open("w", encoding="utf-8")
            self._write({"epoch": self.epoch})

    def close(self):
        if self.file:
            self.file.close()
