"""A notification service: the starting point of the lab.

It already runs: it accepts requests and sends them.
Work through the TODO comments, one step at a time.

python service.py
"""
import hmac
import json
import threading
import uuid

from base import (
    BACKOFF_BASE, BACKOFF_CAP, BREAKER_FAILURES, BREAKER_OPEN,
    BULK, KINDS, LANES, LEASE, PROVIDERS, SECRETS, URGENT, WORKERS,
    BadRequest, BadSignature, BaseService, Job, Refused,
    address_of, message_text, read_preferences, read_request, run,
    sign)

MAX_KEY = 200
SETTLED = "settled"     # claim() closed a delivery without sending

# Step 6. A callback may move a delivery to this state, from these
# only. Nothing ever leaves "delivered".
CALLBACK_FROM = {
    "sent": (),
    "failed": (),
    "delivered": (),
}


def retry_delay(attempts, rng):
    """Seconds to wait after this many attempts."""
    # TODO step 4: exponential backoff with full jitter. The most
    #   is BACKOFF_BASE, doubled for each attempt after the first,
    #   never above BACKOFF_CAP. Return rng() * most.
    return 0.0


class Breaker:
    """Stops calls to a provider that keeps failing.

    closed: calls pass. open: none pass. After BREAKER_OPEN
    seconds, half open: one call passes, as a trial.
    """

    def __init__(self, clock):
        self.clock = clock
        self.lock = threading.Lock()

    # TODO step 5: the three methods. Hold self.lock in each.

    def allow(self):
        """A ticket for one call, or None."""
        return 0

    def cancel(self, ticket):
        """The ticket was not used."""

    def record(self, ticket, ok):
        """The call with this ticket worked, or did not."""


class Service(BaseService):

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.breakers = {name: Breaker(self.clock)
                         for name in PROVIDERS}

    # --- Step 1: accept once

    def accept(self, key, body):
        """Returns the id of the notification."""
        user_id, kind, data = read_request(body)
        now = self.clock()
        new_id = "n_" + uuid.uuid4().hex
        rule = KINDS[kind]
        # TODO step 1: one transaction ("with self.store.writing()
        #   as db:") for everything below. Require a key of at
        #   most MAX_KEY characters (BadRequest). Look it up in
        #   request_keys: the same body gives the first id, another
        #   body raises Refused. A new key is stored with the body
        #   and the id, in the same transaction. To compare bodies,
        #   use json.dumps(body, sort_keys=True).
        with self.store.connect() as db:    # each insert commits
            db.execute(
                "INSERT INTO notifications VALUES (?, ?, ?, ?, ?)",
                (new_id, user_id, kind, json.dumps(data), now))
            for channel in rule.channels:
                address = address_of(user_id, channel)
                state = "pending"
                # TODO step 2: "suppressed" if self.turned_off().
                db.execute(
                    "INSERT INTO deliveries (id, notification_id, "
                    "channel, address, lane, state, next_at, "
                    "expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (f"{new_id}-{channel}", new_id, channel,
                     address, rule.lane, state, now,
                     now + rule.lives))
        return new_id

    # --- Step 2: preferences and end time

    def set_preferences(self, user_id, body):
        """body is {kind: {channel: true or false}}."""
        changes = read_preferences(body)
        # TODO step 2: a kind with KINDS[kind].required cannot be
        #   turned off. Raise Refused, and store nothing at all.
        with self.store.writing() as db:
            db.executemany(
                "INSERT OR REPLACE INTO preferences "
                "VALUES (?, ?, ?, ?)",
                [(user_id, *change) for change in changes])

    def turned_off(self, db, user_id, kind, channel, address):
        """True if we must not send this."""
        # TODO step 2: True if preferences says enabled = 0 (never
        #   for a required kind).
        # TODO step 4: also True if (channel, address) is in
        #   dead_addresses, for every kind.
        return False

    # --- Step 3: lanes

    def next_due(self, db, channel, lanes, now):
        """The delivery to take next, or None."""
        # TODO step 3: only the lanes given, the most urgent first
        #   (the smallest number), then the oldest next_at.
        # TODO step 6: also find 'sending' rows whose lease_until
        #   has passed, before the waiting rows of the same lane.
        return db.execute(
            "SELECT d.*, n.user_id, n.kind, n.data "
            "FROM deliveries d JOIN notifications n "
            "ON n.id = d.notification_id "
            "WHERE d.channel = ? AND d.state = 'pending' "
            "AND d.next_at <= ? ORDER BY d.rowid LIMIT 1",
            (channel, now)).fetchone()

    def plan(self):
        """One (providers, lanes) pair for each worker thread."""
        # TODO step 3: keep some workers for URGENT only.
        # TODO step 5: give each provider its own WORKERS threads.
        return [(PROVIDERS, LANES)] * WORKERS

    # --- Step 4: retries

    def record(self, job, answer):
        """Stores what the provider said. False: too late."""
        now = self.clock()
        with self.store.writing() as db:
            # TODO step 6: only if the row still has job.token and
            #   state 'sending'. Otherwise return False.
            row = db.execute(
                "SELECT * FROM deliveries WHERE id = ?",
                (job.id,)).fetchone()
            status, doubt = answer.status, row["maybe_sent"]
            next_at, state = row["next_at"], "failed"
            if status is None:
                # TODO step 6: remember the doubt (maybe_sent).
                #   "pending" only if self.may_ask_again(), else
                #   "unknown".
                state = "pending"
            elif 200 <= status < 300:
                state = "sent"
            # TODO step 4: 429 and 5xx are "pending" again. For
            #   410 add the address to dead_addresses, in this
            #   transaction. Other statuses stay "failed".
            # TODO step 6: after a missing answer, a later "no" is
            #   "unknown", not "failed".
            if state == "pending":
                # TODO step 4: wait the larger of
                #   answer.retry_after and retry_delay(). If
                #   next_at would reach row["expires"], the state
                #   is "expired" (step 6: "unknown" after doubt).
                next_at = now
            db.execute(
                "UPDATE deliveries SET state = ?, next_at = ?, "
                "maybe_sent = ?, lease_until = NULL WHERE id = ?",
                (state, next_at, doubt, job.id))
        self.log(f"{job.id}: answer {status}, now {state}")
        return True

    # --- Step 5: a pool and a breaker for each provider

    def work_once(self, channel, lanes):
        """Claims and sends one delivery. False: nothing to do."""
        # TODO step 5: ask self.breakers[channel] for a ticket
        #   first. No ticket: claim nothing, return False. A
        #   ticket with nothing to send: cancel(ticket). After the
        #   call: record(ticket, ok), even if send() raises. ok is
        #   True for any answer below 500, also 429.
        job = self.claim(channel, lanes)
        if job is None or job == SETTLED:
            return job == SETTLED
        answer = self.gateway.send(channel, {
            "to": job.address, "text": job.text,
            "ref": job.id, "expires": job.expires}, job.id)
        self.record(job, answer)
        return True

    # --- Step 6: leases, unknown outcomes and callbacks

    def may_ask_again(self, channel, kind):
        """After a missing answer: may we send it once more?"""
        # TODO step 6: yes if the provider takes keys
        #   (self.takes_keys) or the kind says resend.
        return True

    def claim(self, channel, lanes):
        """A Job, SETTLED, or None when nothing is due."""
        now = self.clock()
        with self.store.writing() as db:
            row = self.next_due(db, channel, lanes, now)
            if row is None:
                return None
            kind = row["kind"]
            doubt = row["maybe_sent"]
            end = None
            # TODO step 2: "expired" if now has reached
            #   row["expires"], "suppressed" if self.turned_off().
            # TODO step 6: a row still 'sending' was lost by its
            #   worker, so doubt is 1. If we may not ask again,
            #   end it as "unknown". With doubt, never write
            #   "expired" or "suppressed": write "unknown".
            if end:
                db.execute(
                    "UPDATE deliveries SET state = ?, "
                    "maybe_sent = ?, lease_until = NULL "
                    "WHERE id = ?", (end, doubt, row["id"]))
                self.log(f"{row['id']}: not sent now, {end}")
                return SETTLED
            # TODO step 6: raise token by one, set lease_until to
            #   now + LEASE, and store the doubt.
            token = row["token"]
            db.execute(
                "UPDATE deliveries SET state = 'sending', "
                "attempts = attempts + 1 WHERE id = ?",
                (row["id"],))
        return Job(row["id"], channel, kind, row["address"],
                   message_text(kind, json.loads(row["data"])),
                   row["expires"], token)

    def callback(self, provider, raw, signature):
        """A provider tells us what became of a message."""
        # TODO step 6:
        #   1. Compare sign(SECRETS[provider], raw) with signature
        #      using hmac.compare_digest, on bytes. Wrong:
        #      BadSignature. Only then parse the JSON:
        #      {"ref": delivery id, "status": "sent", "delivered"
        #      or "failed", "reason": "gone" (optional)}.
        #      Anything else: BadRequest.
        #   2. In one transaction, find the delivery by id AND
        #      channel = provider. Change it only if its state is
        #      in CALLBACK_FROM[status] (fill that in, above).
        #   3. "failed" with "gone" marks the address dead, in the
        #      same transaction.


if __name__ == "__main__":
    run(Service)
