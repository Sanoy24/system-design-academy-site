"""A worker process: claim a job, do it, repeat. Ready made.

python worker.py --name A          run until Ctrl+C
python worker.py --drain           stop when no job is left
python worker.py --pause 8         freeze for 8 s on the first job
python worker.py --crash-after-effect
                                   die after the work, before "done"
python worker.py --keep-alive      start again whenever it dies
python worker.py --seed 1          same jitter on every run
"""
import argparse
import math
import os
import random
import subprocess
import sys
import time

import jobs
import targets


def say(name, text):
    print(f"{name}: {text}", flush=True)


def work(args):
    options = {}
    if args.seed is not None:
        options["rng"] = random.Random(args.seed)
    store = jobs.open_store(**options)
    mail = targets.open_mail()
    if args.crash_after_effect:
        def die(job):
            say(args.name, f"job {job.id}: work done, dying now")
            os._exit(1)
        store.complete = die
    pause = args.pause
    try:
        while True:
            job = store.claim(args.name)
            if job is None:
                left = store.stats()
                if args.drain and not left["ready"] + left["running"]:
                    return
                time.sleep(0.2)
                continue
            say(args.name, f"job {job.id} ({job.kind}), "
                           f"attempt {job.attempts}: started")
            if pause:
                say(args.name, f"frozen for {pause:g} s")
                time.sleep(pause)
                pause = 0
            report(args.name, store, job,
                   jobs.handle(store, mail, job))
    finally:
        store.close()
        mail.close()


def report(name, store, job, outcome):
    row = store.con.execute(
        "SELECT last_error, run_at FROM jobs WHERE id = ?",
        (job.id,)).fetchone()
    if outcome == "retry":
        left = max(0.0, row["run_at"] - store.clock())
        wait = math.ceil(left * 10) / 10    # round up
        text = f"failed ({row['last_error']}), retry in {wait:.1f} s"
    elif outcome == "dead":
        text = f"dead-lettered ({row['last_error']})"
    elif outcome == "lost":
        text = "lease lost, result refused"
    else:
        text = "done"
    say(name, f"job {job.id}: {text}")


def keep_alive(argv):
    """What a process supervisor does: restart what has died."""
    command = [sys.executable, __file__]
    command += [a for a in argv if a != "--keep-alive"]
    while subprocess.run(command).returncode != 0:
        print("supervisor: the worker died, starting a new one",
              flush=True)
        time.sleep(1)


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--name", default="A")
    parser.add_argument("--drain", action="store_true")
    parser.add_argument("--pause", type=float, default=0)
    parser.add_argument("--crash-after-effect", action="store_true")
    parser.add_argument("--keep-alive", action="store_true")
    parser.add_argument("--seed", type=int)
    args = parser.parse_args(argv)
    try:
        if args.keep_alive:
            keep_alive(argv)
        else:
            work(args)
    except KeyboardInterrupt:
        say(args.name, "stopped")


if __name__ == "__main__":
    main(sys.argv[1:])
