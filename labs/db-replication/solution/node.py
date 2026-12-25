"""One node of a replicated key-value store: the finished version.

python solution/node.py 7400
python solution/node.py 7401 --replica-of 127.0.0.1:7400
"""
import argparse
import sys
import threading
import time
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parent.parent))

import wire  # noqa: E402
from store import Store  # noqa: E402

POLL = 0.2          # how long a primary holds an empty fetch open
READ_WAIT = 1.0     # how long a read waits for a replica to catch up
RETRY = 0.05        # the pause before a replica tries again


class Node:
    """A primary, a replica, or a fenced former primary."""

    def __init__(self, port=0, replica_of=None, sync=False,
                 sync_timeout=2.0, log_path=None):
        self.store = Store(log_path)
        self.role = "replica" if replica_of else "primary"
        self.primary = replica_of
        self.epoch = self.store.epoch
        self.sync = sync
        self.sync_timeout = sync_timeout
        self.acked = {}     # replica address -> position it has stored
        self.changed = threading.Condition()    # also the lock
        self.stopped = False
        self.server = wire.Server(port, self.handle)
        self.address = self.server.address
        self.follower = threading.Thread(target=self.follow, daemon=True)

    def start(self):
        self.server.start()
        self.follower.start()
        return self

    def stop(self):
        with self.changed:
            self.stopped = True
            self.changed.notify_all()
        self.server.stop()
        self.follower.join(5)
        with self.changed:
            self.store.close()

    # ----- requests ---------------------------------------------------

    def handle(self, request):
        with self.changed:
            self.observe(request.get("epoch", 0))
        commands = {"set": self.set, "get": self.get,
                    "fetch": self.fetch, "status": self.status,
                    "promote": self.promote,
                    "follow": self.change_primary}
        if request.get("cmd") not in commands:
            return {"ok": False, "error": "unknown command"}
        return commands[request["cmd"]](request)

    def refusal(self):
        error = "fenced" if self.role == "fenced" else "not primary"
        return {"ok": False, "error": error, "epoch": self.epoch,
                "primary": self.primary}

    def set(self, request):
        with self.changed:
            if self.role != "primary":
                return self.refusal()
            entry = self.store.add(request["key"], request["value"],
                                   self.epoch)
            position = entry["position"]
            self.changed.notify_all()       # wakes waiting fetches
            reply = {"ok": True, "position": position,
                     "epoch": entry["epoch"]}
            if not self.sync:
                return reply

            def confirmed():
                return max(self.acked.values(), default=0) >= position

            def done():
                return (confirmed() or self.stopped
                        or self.role != "primary")

            self.changed.wait_for(done, self.sync_timeout)
            if self.role != "primary" or not confirmed():
                # It is in our log and may still reach a replica.
                reply.update(ok=False, error="unknown")
            return reply

    def get(self, request):
        wanted = request.get("min_position", 0)
        with self.changed:
            self.changed.wait_for(
                lambda: self.store.position >= wanted or self.stopped,
                request.get("wait", READ_WAIT))
            if self.store.position < wanted:
                return {"ok": False, "error": "behind",
                        "position": self.store.position}
            return {"ok": True,
                    "value": self.store.data.get(request["key"]),
                    "position": self.store.position,
                    "epoch": self.epoch}

    def status(self, request):
        with self.changed:
            return {"ok": True, "role": self.role, "epoch": self.epoch,
                    "position": self.store.position,
                    "primary": self.primary, "acked": dict(self.acked)}

    def change_primary(self, request):
        with self.changed:
            self.role = "replica"
            self.primary = request["primary"]
            self.acked.clear()
            self.changed.notify_all()
            return {"ok": True, "role": self.role}

    # ----- the primary's side of replication ---------------------------

    def fetch(self, request):
        """A replica asks for the entries after the ones it has."""
        after = request["after"]
        with self.changed:
            if self.role != "primary":
                return self.refusal()
            if (after > self.store.position or
                    self.store.epoch_at(after) != request["after_epoch"]):
                return {"ok": False, "error": "diverged",
                        "epoch": self.epoch}
            # Asking for what follows "after" says: I have stored it.
            self.acked[request["name"]] = after
            self.changed.notify_all()
            self.changed.wait_for(
                lambda: self.store.position > after or self.stopped
                or self.role != "primary", POLL)
            if self.role != "primary":
                return self.refusal()
            return {"ok": True, "epoch": self.epoch,
                    "entries": self.store.after(after)}

    # ----- the replica's side of replication ---------------------------

    def follow(self):
        """Runs in its own thread for as long as the node runs."""
        while not self.stopped:
            if self.role == "replica":
                self.pull_from(self.primary)
            self.pause()

    def pause(self):
        time.sleep(RETRY)

    def pull_from(self, address):
        """Fetches from one primary until something goes wrong."""
        try:
            with wire.Connection(address) as link:
                while (not self.stopped and self.role == "replica"
                       and self.primary == address):
                    reply = link.call(self.fetch_request())
                    if reply.get("error") == "diverged":
                        self.discard_log(reply["epoch"])
                    elif reply["ok"]:
                        self.receive(reply["entries"], reply["epoch"])
                        if not reply["entries"]:
                            self.pause()
                    else:
                        return
        except OSError:
            pass                # the primary is unreachable

    def fetch_request(self):
        with self.changed:
            position = self.store.position
            return {"cmd": "fetch", "name": self.address,
                    "epoch": self.epoch, "after": position,
                    "after_epoch": self.store.epoch_at(position)}

    def receive(self, entries, epoch):
        """Appends what the primary of the given epoch sent."""
        with self.changed:
            if self.role != "replica" or epoch < self.epoch:
                return          # promoted meanwhile, or a stale primary
            self.observe(epoch)
            for entry in entries:
                # Skip what we have already, and never leave a gap.
                if entry["position"] == self.store.position + 1:
                    self.store.append(entry)
            self.changed.notify_all()

    # ----- failover ---------------------------------------------------

    def observe(self, epoch):
        """Called with the lock held, with any epoch we are told."""
        if epoch > self.epoch:
            self.epoch = epoch
            self.store.set_epoch(epoch)
            if self.role == "primary":
                self.role = "fenced"    # someone newer has taken over
            self.changed.notify_all()

    def promote(self, request):
        with self.changed:
            if self.role != "primary":
                self.epoch += 1
                self.store.set_epoch(self.epoch)
                self.role, self.primary = "primary", None
                self.acked.clear()
                self.changed.notify_all()
            return {"ok": True, "role": self.role, "epoch": self.epoch,
                    "position": self.store.position}

    def discard_log(self, epoch):
        """Our log has entries the primary does not. Start again."""
        with self.changed:
            if self.role == "replica" and epoch >= self.epoch:
                self.observe(epoch)
                self.store.clear()


def main():
    parser = argparse.ArgumentParser(description="Run one node.")
    parser.add_argument("port", type=int)
    parser.add_argument("--replica-of", metavar="HOST:PORT")
    parser.add_argument("--sync", action="store_true",
                        help="confirm a write only after a replica has it")
    parser.add_argument("--sync-timeout", type=float, default=2.0)
    parser.add_argument("--log", help="file that keeps the log")
    options = parser.parse_args()
    node = Node(options.port, options.replica_of, options.sync,
                options.sync_timeout, options.log).start()
    print(f"{node.role} on {node.address}, epoch {node.epoch}, "
          f"position {node.store.position}", flush=True)
    shown = None
    try:
        while True:
            time.sleep(0.2)
            now = (node.role, node.epoch, node.store.position)
            if now != shown:
                shown = now
                print(f"  {now[0]}: epoch {now[1]}, position {now[2]}",
                      flush=True)
    except KeyboardInterrupt:
        node.stop()


if __name__ == "__main__":
    main()
