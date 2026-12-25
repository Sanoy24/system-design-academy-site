"""One node of a replicated key-value store: the starting point.

It already runs: a primary stores writes, and a replica connects to it.
Nothing is copied yet. Work through the TODO comments, step by step.

python node.py 7400
python node.py 7401 --replica-of 127.0.0.1:7400
"""
import argparse
import threading
import time

import wire
from store import Store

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
            self.changed.notify_all()       # wakes waiting fetches
            reply = {"ok": True, "position": entry["position"],
                     "epoch": entry["epoch"]}
            # TODO step 3: when self.sync is true, wait here until some
            #   replica has stored this position (self.acked), for at
            #   most self.sync_timeout seconds. Use
            #   self.changed.wait_for, which releases the lock while it
            #   waits. On failure reply with ok False and the error
            #   "unknown": the entry is still in the log.
            return reply

    def get(self, request):
        with self.changed:
            # TODO step 4: the request may carry "min_position". Wait
            #   until the log reaches it, for at most
            #   request.get("wait", READ_WAIT) seconds. If it does not,
            #   reply {"ok": False, "error": "behind", "position": ...}.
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
            # TODO step 5: if our log does not contain the replica's last
            #   entry (position after, epoch request["after_epoch"]),
            #   reply {"ok": False, "error": "diverged",
            #   "epoch": self.epoch}.
            # TODO step 3: the request shows that the replica has stored
            #   everything up to "after". Record that in self.acked
            #   under request["name"], and wake waiting writes.
            self.changed.wait_for(
                lambda: self.store.position > after or self.stopped
                or self.role != "primary", POLL)
            if self.role != "primary":
                return self.refusal()
            # TODO step 1: send the entries that follow "after".
            return {"ok": True, "epoch": self.epoch, "entries": []}

    # ----- the replica's side of replication ---------------------------

    def follow(self):
        """Runs in its own thread for as long as the node runs."""
        while not self.stopped and self.role != "replica":
            self.pause()
        # TODO step 2: pull_from returns when the connection breaks, and
        #   then this thread ends. Keep going for as long as the node
        #   runs, pausing between attempts.
        if not self.stopped:
            self.pull_from(self.primary)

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
            # TODO step 1: append the entries to self.store.
            # TODO step 2: skip entries we have already, and never
            #   leave a gap in the positions.
            # TODO step 5: take nothing if this node is no longer a
            #   replica, or if epoch is older than self.epoch.
            self.changed.notify_all()

    # ----- failover ---------------------------------------------------

    def observe(self, epoch):
        """Called with the lock held, with any epoch we are told."""
        # TODO step 5: a newer epoch must be remembered
        #   (self.store.set_epoch). A primary that hears of one has been
        #   replaced: its role becomes "fenced".

    def promote(self, request):
        with self.changed:
            # TODO step 5: turn this node into the primary of a new
            #   epoch, one higher than the current one.
            return {"ok": False, "error": "not written yet"}

    def discard_log(self, epoch):
        """Our log has entries the primary does not. Start again."""
        # TODO step 5: if we are a replica and the epoch is not older
        #   than ours, clear the store.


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
