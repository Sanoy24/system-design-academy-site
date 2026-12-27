"""One possible answer. Open it after you have tried.

python solution/service.py
"""
import hmac
import json
import sys
import threading
import uuid
from pathlib import Path

sys.path.append(str(Path(__file__).resolve().parent.parent))

from base import (  # noqa: E402
    BACKOFF_BASE, BACKOFF_CAP, BREAKER_FAILURES, BREAKER_OPEN,
    KINDS, LANES, LEASE, PROVIDERS, SECRETS, URGENT, WORKERS,
    BadRequest, BadSignature, BaseService, Job, Refused,
    address_of, message_text, read_preferences, read_request, run,
    sign)

MAX_KEY = 200
SETTLED = "settled"     # claim() closed a delivery without sending

# A callback may move a delivery to this state, from these only.
# Nothing ever leaves "delivered".
CALLBACK_FROM = {
    "sent": ("pending", "sending", "unknown"),
    "failed": ("pending", "sending", "unknown", "sent"),
    "delivered": ("pending", "sending", "unknown", "sent",
                  "failed", "expired", "suppressed"),
}


def retry_delay(attempts, rng):
    """Exponential backoff with full jitter."""
    most = min(BACKOFF_CAP,
               BACKOFF_BASE * 2 ** min(attempts - 1, 30))
    return rng() * most


class Breaker:
    """Stops calls to a provider that keeps failing.

    closed: calls pass. open: none pass. After BREAKER_OPEN
    seconds, half open: one call passes, as a trial.
    """

    def __init__(self, clock):
        self.clock = clock
        self.lock = threading.Lock()
        self.state = "closed"
        self.failures = 0
        self.until = 0.0
        self.trial = False          # a trial call is out
        self.round = 0              # goes up at each change

    def allow(self):
        """A ticket for one call, or None."""
        with self.lock:
            if self.state == "open":
                if self.clock() < self.until:
                    return None
                self._change("half")
            if self.state == "half":
                if self.trial:
                    return None
                self.trial = True
            return self.round

    def cancel(self, ticket):
        """The ticket was not used."""
        with self.lock:
            if ticket == self.round:
                self.trial = False

    def record(self, ticket, ok):
        with self.lock:
            if ticket != self.round:
                return      # a late answer from before a change
            if ok:
                self.failures = 0
                if self.state == "half":
                    self._change("closed")
                return
            self.failures += 1
            if (self.state == "half"
                    or self.failures >= BREAKER_FAILURES):
                self.until = self.clock() + BREAKER_OPEN
                self._change("open")

    def _change(self, state):
        self.state = state
        self.round += 1
        self.failures = 0
        self.trial = False


class Service(BaseService):

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.breakers = {name: Breaker(self.clock)
                         for name in PROVIDERS}

    # --- Step 1: accept once

    def accept(self, key, body):
        """Returns the id of the notification."""
        if not key or len(key) > MAX_KEY:
            raise BadRequest("send an Idempotency-Key header")
        user_id, kind, data = read_request(body)
        same = json.dumps(body, sort_keys=True)
        now = self.clock()
        with self.store.writing() as db:
            # Looking and then inserting is safe only because this
            # transaction already holds the write lock.
            found = db.execute(
                "SELECT body, notification_id FROM request_keys "
                "WHERE key = ?", (key,)).fetchone()
            if found:
                if found["body"] != same:
                    raise Refused("this key was used for another "
                                  "request")
                return found["notification_id"]
            new_id = "n_" + uuid.uuid4().hex
            db.execute(
                "INSERT INTO notifications VALUES (?, ?, ?, ?, ?)",
                (new_id, user_id, kind, json.dumps(data), now))
            rule = KINDS[kind]
            for channel in rule.channels:
                address = address_of(user_id, channel)
                state = "pending"
                if self.turned_off(db, user_id, kind, channel,
                                   address):
                    state = "suppressed"
                db.execute(
                    "INSERT INTO deliveries (id, notification_id, "
                    "channel, address, lane, state, next_at, "
                    "expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (f"{new_id}-{channel}", new_id, channel,
                     address, rule.lane, state, now,
                     now + rule.lives))
            db.execute(
                "INSERT INTO request_keys VALUES (?, ?, ?)",
                (key, same, new_id))
        return new_id       # the commit has happened

    # --- Step 2: preferences and end time

    def set_preferences(self, user_id, body):
        """body is {kind: {channel: true or false}}."""
        changes = read_preferences(body)
        for kind, _, enabled in changes:
            if KINDS[kind].required and not enabled:
                raise Refused(f"{kind} cannot be turned off")
        with self.store.writing() as db:
            db.executemany(
                "INSERT OR REPLACE INTO preferences "
                "VALUES (?, ?, ?, ?)",
                [(user_id, *change) for change in changes])

    def turned_off(self, db, user_id, kind, channel, address):
        if db.execute(
                "SELECT 1 FROM dead_addresses WHERE channel = ? "
                "AND address = ?", (channel, address)).fetchone():
            return True
        if KINDS[kind].required:
            return False
        found = db.execute(
            "SELECT enabled FROM preferences WHERE user_id = ? AND "
            "kind = ? AND channel = ?",
            (user_id, kind, channel)).fetchone()
        return bool(found) and not found["enabled"]

    # --- Step 3: lanes

    def next_due(self, db, channel, lanes, now):
        """The delivery to take next, or None."""
        for lane in sorted(lanes):
            # First one whose lease ran out, then a waiting one.
            for state, column in (("sending", "lease_until"),
                                  ("pending", "next_at")):
                row = db.execute(
                    "SELECT d.*, n.user_id, n.kind, n.data "
                    "FROM deliveries d JOIN notifications n "
                    "ON n.id = d.notification_id "
                    "WHERE d.channel = ? AND d.state = ? AND "
                    f"d.lane = ? AND d.{column} <= ? "
                    f"ORDER BY d.{column} LIMIT 1",
                    (channel, state, lane, now)).fetchone()
                if row:
                    return row
        return None

    def plan(self):
        """One (providers, lanes) pair for each worker thread."""
        threads = []
        for name in PROVIDERS:
            # A pool for each provider, one of it kept for urgent.
            threads.append(((name,), (URGENT,)))
            threads += [((name,), LANES)] * (WORKERS - 1)
        return threads

    # --- Step 4: retries

    def record(self, job, answer):
        """Stores what the provider said. False: too late."""
        now = self.clock()
        with self.store.writing() as db:
            row = db.execute(
                "SELECT * FROM deliveries WHERE id = ? AND "
                "token = ? AND state = 'sending'",
                (job.id, job.token)).fetchone()
            if row is None:
                self.log(f"{job.id}: result dropped, the delivery "
                         "has moved on")
                return False
            status, doubt = answer.status, row["maybe_sent"]
            next_at, state = row["next_at"], "failed"
            if status is None:
                doubt = 1
                state = "unknown"
                if self.may_ask_again(job.channel, job.kind):
                    state = "pending"
            elif 200 <= status < 300:
                state = "sent"
            elif status == 429 or status >= 500:
                state = "pending"
            else:
                if status == 410:   # the address is gone
                    db.execute(
                        "INSERT OR IGNORE INTO dead_addresses "
                        "VALUES (?, ?)", (job.channel, job.address))
                if doubt:   # an earlier try may have arrived
                    state = "unknown"
            if state == "pending":
                wait = max(answer.retry_after,
                           retry_delay(row["attempts"], self.rng))
                next_at = now + wait
                if next_at >= row["expires"]:
                    state = "unknown" if doubt else "expired"
            db.execute(
                "UPDATE deliveries SET state = ?, next_at = ?, "
                "maybe_sent = ?, lease_until = NULL WHERE id = ?",
                (state, next_at, doubt, job.id))
        self.log(f"{job.id}: answer {status}, now {state}")
        return True

    # --- Step 5: a pool and a breaker for each provider

    def work_once(self, channel, lanes):
        """Claims and sends one delivery. False: nothing to do."""
        breaker = self.breakers[channel]
        ticket = breaker.allow()
        if ticket is None:
            return False
        used = False
        try:
            job = self.claim(channel, lanes)
            if job is None or job == SETTLED:
                return job == SETTLED
            used = True
            ok = False
            try:
                answer = self.gateway.send(channel, {
                    "to": job.address, "text": job.text,
                    "ref": job.id, "expires": job.expires}, job.id)
                # 429 is an answer: the provider works.
                ok = (answer.status is not None
                      and answer.status < 500)
            finally:
                breaker.record(ticket, ok)
            self.record(job, answer)
            return True
        finally:
            if not used:
                breaker.cancel(ticket)

    # --- Step 6: leases, unknown outcomes and callbacks

    def may_ask_again(self, channel, kind):
        """After a missing answer: may we send it once more?"""
        return channel in self.takes_keys or KINDS[kind].resend

    def claim(self, channel, lanes):
        """A Job, SETTLED, or None when nothing is due."""
        now = self.clock()
        with self.store.writing() as db:
            row = self.next_due(db, channel, lanes, now)
            if row is None:
                return None
            kind = row["kind"]
            # Still 'sending': its worker never reported back.
            lost = row["state"] == "sending"
            doubt = int(lost or row["maybe_sent"])
            end = None
            if lost and not self.may_ask_again(channel, kind):
                end = "unknown"
            elif now >= row["expires"]:
                end = "expired"
            elif self.turned_off(db, row["user_id"], kind, channel,
                                 row["address"]):
                end = "suppressed"
            if end:
                if doubt:
                    end = "unknown"     # it may have been sent
                db.execute(
                    "UPDATE deliveries SET state = ?, "
                    "maybe_sent = ?, lease_until = NULL "
                    "WHERE id = ?", (end, doubt, row["id"]))
                self.log(f"{row['id']}: not sent now, {end}")
                return SETTLED
            token = row["token"] + 1
            db.execute(
                "UPDATE deliveries SET state = 'sending', "
                "token = ?, attempts = attempts + 1, "
                "lease_until = ?, maybe_sent = ? WHERE id = ?",
                (token, now + LEASE, doubt, row["id"]))
        return Job(row["id"], channel, kind, row["address"],
                   message_text(kind, json.loads(row["data"])),
                   row["expires"], token)

    def callback(self, provider, raw, signature):
        """A provider tells us what became of a message."""
        expected = sign(SECRETS[provider], raw)
        # Compare as bytes, in constant time.
        if not hmac.compare_digest(expected.encode(),
                                   signature.encode()):
            raise BadSignature()
        try:
            body = json.loads(raw)
            ref, news = body["ref"], body["status"]
            allowed = CALLBACK_FROM[news]
            if not isinstance(ref, str):
                raise TypeError
        except (ValueError, KeyError, TypeError):
            raise BadRequest("bad callback") from None
        with self.store.writing() as db:
            row = db.execute(
                "SELECT state, address FROM deliveries WHERE "
                "id = ? AND channel = ?", (ref, provider)).fetchone()
            if row is None or row["state"] not in allowed:
                return              # a repeat, or old news
            db.execute(
                "UPDATE deliveries SET state = ?, "
                "lease_until = NULL WHERE id = ?", (news, ref))
            if news == "failed" and body.get("reason") == "gone":
                db.execute(
                    "INSERT OR IGNORE INTO dead_addresses "
                    "VALUES (?, ?)", (provider, row["address"]))
        self.log(f"{ref}: callback, now {news}")


if __name__ == "__main__":
    run(Service)
