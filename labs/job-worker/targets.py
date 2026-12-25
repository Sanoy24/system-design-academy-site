"""The things that jobs work on. Ready made.

The mail service is "another system": it has its own file, mail.db,
and no transaction can cover it and jobs.db together.

python targets.py down            the mail service stops answering
python targets.py up              it works again
python targets.py slow 2          each email takes 2 seconds
python targets.py block ann@x.io  this address is refused for ever
python targets.py unblock ann@x.io
python targets.py sent            the emails that really went out
"""
import os
import sys
import time

import db

SCHEMA = """
CREATE TABLE IF NOT EXISTS sent (
    id      INTEGER PRIMARY KEY,
    key     TEXT UNIQUE,          -- empty keys never match
    address TEXT NOT NULL,
    text    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
    name TEXT PRIMARY KEY, value TEXT NOT NULL
);
"""


class TemporaryError(Exception):
    """Trying again later may work."""


class PermanentError(Exception):
    """Trying again will fail in the same way."""


class MailService:
    def __init__(self, path):
        self.con = db.open_database(path, SCHEMA)

    def close(self):
        self.con.close()

    def setting(self, name, default=""):
        row = self.con.execute(
            "SELECT value FROM settings WHERE name = ?",
            (name,)).fetchone()
        return row[0] if row else default

    def set(self, name, value):
        self.con.execute(
            "INSERT OR REPLACE INTO settings VALUES (?, ?)",
            (name, value))

    def send(self, address, text, key=None):
        """Send one email. A key seen before sends nothing."""
        if self.setting("down") == "yes":
            raise TemporaryError("mail service is down")
        if self.setting("block " + address):
            raise PermanentError("address is blocked")
        time.sleep(float(self.setting("slow", "0")))
        cursor = self.con.execute(
            "INSERT OR IGNORE INTO sent (key, address, text)"
            " VALUES (?, ?, ?)", (key, address, text))
        return "sent" if cursor.rowcount else "already sent"

    def sent(self):
        return [(r["address"], r["text"]) for r in self.con.execute(
            "SELECT address, text FROM sent ORDER BY id")]


def add_points(con, customer, points):
    """Change a balance in our own database, on connection con."""
    con.execute(
        "INSERT INTO accounts VALUES (?, ?) ON CONFLICT (customer)"
        " DO UPDATE SET points = points + excluded.points",
        (customer, points))


def export():
    """A job with a bug that ends the whole process, the way
    running out of memory does. No except block can catch it."""
    print("export: the process dies here", flush=True)
    os._exit(1)


def open_mail():
    os.makedirs(db.DATA, exist_ok=True)
    return MailService(os.path.join(db.DATA, "mail.db"))


def main(args):
    mail = open_mail()
    try:
        match args:
            case ["down"]:
                mail.set("down", "yes")
            case ["up"]:
                mail.set("down", "no")
            case ["slow", seconds]:
                mail.set("slow", str(float(seconds)))
            case ["block", address]:
                mail.set("block " + address, "yes")
            case ["unblock", address]:
                mail.set("block " + address, "")
            case ["sent"]:
                for address, text in mail.sent():
                    print(f"{address}: {text}")
                print(f"emails sent: {len(mail.sent())}")
            case _:
                print(__doc__)
    finally:
        mail.close()


if __name__ == "__main__":
    main(sys.argv[1:])
