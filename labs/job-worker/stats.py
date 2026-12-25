"""Look at the queue and the dead-letter queue. Ready made.

python stats.py              counts and the oldest waiting job
python stats.py watch        the same, every second, until Ctrl+C
python stats.py dead         the dead-letter queue
python stats.py show 3       one job and its history
python stats.py redrive 3    put a dead job back (or: redrive all)
python stats.py points       the balances
python stats.py reset        delete every job and email
"""
import shutil
import sys
import time

import db
import jobs


def summary(store):
    s = store.stats()
    line = "  ".join(f"{name} {s[name]}" for name in
                     ("ready", "running", "done", "dead"))
    age = s["oldest_age"]
    line += "  oldest " + ("-" if age is None else f"{age:.1f} s")
    print(line, flush=True)


def show(store, job_id):
    job = store.con.execute(
        "SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
    if job is None:
        print(f"no job {job_id}")
        return
    print(f"job {job['id']}  {job['kind']}  {job['state']}  "
          f"attempts {job['attempts']}")
    print(f"  {job['payload']}")
    rows = store.con.execute(
        "SELECT * FROM history WHERE job_id = ? ORDER BY id",
        (job_id,)).fetchall()
    for row in rows:
        print(f"  {row['at'] - rows[0]['at']:6.1f} s  "
              f"attempt {row['attempt']}  {row['event']}")


def dead_ids(store):
    return [r["id"] for r in store.con.execute(
        "SELECT id FROM jobs WHERE state = 'dead' ORDER BY id")]


def main(args):
    if args == ["reset"]:
        try:
            shutil.rmtree(db.DATA)
        except FileNotFoundError:
            pass
        except OSError as error:
            print(f"not deleted, stop all workers first: {error}")
            return
        print("deleted")
        return
    store = jobs.open_store()
    try:
        match args:
            case []:
                summary(store)
            case ["watch"]:
                while True:
                    summary(store)
                    time.sleep(1)
            case ["dead"]:
                for job_id in dead_ids(store):
                    show(store, job_id)
                print(f"{len(dead_ids(store))} dead")
            case ["show", job_id]:
                show(store, int(job_id))
            case ["redrive", which]:
                ids = (dead_ids(store) if which == "all"
                       else [int(which)])
                for job_id in ids:
                    try:
                        ok = store.redrive(job_id)
                    except jobs.QueueFull as error:
                        print(f"job {job_id}: {error}")
                        break
                    print(f"job {job_id}: "
                          + ("redriven" if ok else "not redriven"))
            case ["points"]:
                for row in store.con.execute(
                        "SELECT * FROM accounts ORDER BY customer"):
                    print(f"{row['customer']}: {row['points']}")
            case _:
                print(__doc__)
    except KeyboardInterrupt:
        pass
    finally:
        store.close()


if __name__ == "__main__":
    main(sys.argv[1:])
