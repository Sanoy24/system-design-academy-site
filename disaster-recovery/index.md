# Disaster Recovery

> Set recovery point and recovery time objectives, estimate how long a restore takes, and recover PostgreSQL to the moment before a mistake.

Source: https://sanoy24.github.io/system-design-academy-site/disaster-recovery/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> A replica copies your mistakes at once. Only a copy from the past brings the data back, and only a restore proves that you have one.

On a weekday morning a developer runs a cleanup query on the production database. The `WHERE` clause is missing. Every order is deleted and the delete is committed.

The company has two standbys in other zones, automatic failover and health checks, all working as designed. Within a fraction of a second both standbys have deleted every order too. Nothing fails over, because nothing is broken. The database is healthy and empty.

A nightly backup job has reported success for a year. Nobody has ever restored one of its files. The next hour decides whether this is a bad day or the end of the company, and almost everything that decides it was settled months before. This chapter is about those decisions.

## What you will learn

By the end of this chapter you should be able to:

- Match each kind of disaster to the defence that covers it.
- Set a recovery point objective and a recovery time objective for each kind of data.
- Estimate how long a restore takes, and find which part dominates.
- Recover a PostgreSQL database to a moment just before a mistake.
- Keep copies that an attacker with your passwords cannot destroy.
- Test a restore so that a missing piece is found before the disaster.
- Choose a recovery strategy and say what it costs.

This chapter builds on [high availability](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md), [replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md) and [geographic distribution](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md).

## The family photographs

A family keeps its photographs on a laptop and on a second disk beside it. Every picture is copied to the disk at once.

A broken laptop is no problem. But a burglar takes both, and so does a fire. A child who deletes an album deletes it from both. So a sensible family also keeps a copy somewhere else, made at intervals, which the child cannot reach. And once in a while someone opens that copy to see that the pictures are really there.

The comparison is weak in one way. A person notices a missing album by looking. A database can be wrong in one row in a thousand for weeks, and every screen looks normal.

## What counts as a disaster

A **disaster** is an event that the normal redundancy of a system cannot absorb. **Disaster recovery** is the plan, the copies and the practice that bring the service and its data back afterwards. High availability hides a failed part. Disaster recovery handles the cases where hiding is impossible.

The kinds differ, and so do the defences.

| Disaster | Example | What a replica does | What covers it |
|---|---|---|---|
| Human mistake | `DELETE` with no `WHERE` | Copies it | Point-in-time recovery |
| Slow corruption | A release writes wrong totals for weeks | Copies it | Long retention, validation, repair |
| Attack | Stolen admin account, ransomware | Copies it, or is destroyed too | Copies out of reach |
| Lost site | Fire, flood, regional outage | Helps only if elsewhere | Copies and capacity elsewhere |
| Lost provider account | Suspended or deleted account | Goes with it | A copy held outside that account |

A **replica** is a live copy, so it follows every change, good or bad. A **backup** is a copy from the past that later changes cannot touch. You need both. A replica that is deliberately an hour behind, a **delayed replica**, gives a window to stop a mistake if you notice within the hour. It does not replace backups, because a mistake found tomorrow has already arrived there.

Google's chapter on data integrity puts it in one line: [replication and redundancy are not recoverability](https://sre.google/sre-book/data-integrity/).

A cheaper layer comes before backups for user mistakes: **soft deletion**. The application marks a record as deleted and removes it for real only after a delay, so a customer or a support agent can undo. It protects only against deletion through your application, not against SQL typed by hand or an attacker.

## RPO and RTO

Two numbers describe what a recovery has to achieve.

- The **recovery point objective (RPO)** is how much recent data you accept losing, measured in time. An RPO of 5 minutes means that after recovery, at most the last 5 minutes of changes may be gone.
- The **recovery time objective (RTO)** is how long the service may be down, from the disruption until it serves users again.

```mermaid
flowchart TB
  A["Last recoverable point"] -->|"data lost: recovery point"| B["Disaster"]
  B -->|"time down: recovery time"| C["Service restored"]
```

1. The last moment from which you can rebuild the data lies before the disaster. Everything written after it is lost.
2. The service is down until recovery completes.
3. The first gap depends on how often changes are copied away. The second depends on how fast you can act and restore.

An **objective** is a promise you design for. What a drill measures is the actual figure, and until you have one, the objective is a hope.

### One pair per kind of data

One RPO for the whole company is either too expensive or too loose. Set it by what losing the data would cost.

| Data (examples) | RPO | RTO | Because |
|---|---|---|---|
| Orders and payments | Under 1 minute | 1 hour | Money changed hands |
| User profiles | 15 minutes | 4 hours | Annoying to re-enter |
| Search index | Not applicable | 8 hours | Rebuilt from the orders |
| Debug logs | 1 day | Days | Little is lost |

The figures are examples. The method is the point: ask the owner of the data what one lost hour costs, and what one hour of standstill costs, and then compare with the price of the machinery. Data that can be **derived** from other data needs no backup of its own, only a tested way to rebuild it and a realistic estimate of how long that takes.

### Where the recovery time goes

Restoring is only one part of the RTO.

```mermaid
flowchart TB
  N["Notice and decide"] --> F["Fetch and restore<br/>the full backup"]
  F --> R["Replay the log<br/>up to the target"]
  R --> C["Check the data"]
  C --> D["Redirect and reopen"]
```

1. **Notice and decide.** A deleted table may be noticed in seconds. Wrong totals may take weeks. Then someone with authority must decide to restore.
2. **Fetch and restore.** Copy the backup to a machine and unpack it. For a large database this is hours.
3. **Replay.** Apply every change recorded since the backup.
4. **Check.** Confirm that the data is what you expect, before users add to it.
5. **Redirect.** Point the applications at the recovered system, rebuild caches and indexes, reopen.

The arithmetic of the middle steps is simple and often surprising. A 2 TB database fetched at 250 MB/s takes 2,000,000 ÷ 250 = 8,000 seconds, about 2.2 hours. A [worked example](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md#worked-example-a-shop-with-four-stores) adds the rest.

## How backups work

### Logical and physical

A **logical backup** holds the statements or rows needed to recreate the data. In PostgreSQL that is `pg_dump`. It is portable between machines and versions, and you can restore one table. It [dumps a single database](https://www.postgresql.org/docs/18/app-pgdump.html): roles and other cluster-wide objects need `pg_dumpall`. Restoring means reloading every row and rebuilding every index, which is slow for large data.

A **physical backup** copies the database's files. `pg_basebackup` takes one while the server runs, always of [the entire cluster](https://www.postgresql.org/docs/18/app-pgbasebackup.html), a **cluster** being one server with all its databases. Restoring is mostly copying files.

### Full and incremental

A **full backup** holds everything. An **incremental backup** holds only what changed since an earlier backup, so it is smaller and quicker to take. Restoring needs the full one and every incremental it depends on. PostgreSQL 17 added incremental base backups; they need [`summarize_wal`, which is off by default](https://www.postgresql.org/docs/18/runtime-config-wal.html), and `pg_combinebackup` to merge the chain before use. A longer chain saves space and adds pieces that can be lost.

### Log archiving and point-in-time recovery

A backup at midnight gives an RPO of up to 24 hours. To do better, keep the changes too. PostgreSQL writes every change to its **write-ahead log (WAL)** before the data files ([replication](https://sanoy24.github.io/system-design-academy-site/replication/index.md#shipping-the-write-ahead-log) ships the same log to standbys). The log comes in files called **segments**, 16 MB by default. **Log archiving** copies each finished segment somewhere safe, through a command you supply, `archive_command`.

**Point-in-time recovery (PITR)** then means: restore a physical backup, and replay archived WAL up to a chosen moment.

```mermaid
flowchart TB
  B["Base backup<br/>Sunday 00:00"] --> W["Archived WAL<br/>segment after segment"]
  W --> T["Stop at 10:41:59<br/>just before the mistake"]
```

1. The base backup is the starting state.
2. The archived segments hold every change since, in order.
3. Replay stops at the target, so the mistake never happens in the recovered copy.

Three facts limit it.

**Only finished segments are archived.** On a quiet system a segment may take hours to fill, and until then those changes exist only on the database server. [`archive_timeout`](https://www.postgresql.org/docs/18/runtime-config-wal.html) forces a new segment after a set time; it is 0, meaning off, unless you set it. The documentation says a minute or so is usually reasonable. For a smaller RPO, stream the log continuously to another machine.

**The archive command must be honest.** PostgreSQL requires it to [return zero exit status if and only if it succeeds](https://www.postgresql.org/docs/18/continuous-archiving.html), and it should refuse to overwrite an existing file. When it fails, WAL piles up in `pg_wal/`, and a full disk stops the database. Watch for failed archiving.

**A crash can leave a half file.** A plain `cp` writes straight to the final name. If the machine dies midway, a short file remains, and a command that refuses to overwrite then fails for ever. A power cut can also lose a copy that was never flushed to disk, although PostgreSQL was told it succeeded. Real archiving tools write to a temporary name, flush, then rename.

PITR restores a whole cluster, [not one database or table](https://www.postgresql.org/docs/18/continuous-archiving.html), and a `pg_dump` file cannot take part in it. It also does not restore edits to the configuration files.

## Copies the attacker cannot reach

A backup that an administrator can delete can be deleted by anyone who steals the administrator's password. Much ransomware tries to delete or encrypt the backups it can reach. The US agency CISA advises: [maintain offline, encrypted backups of critical data, and regularly test](https://www.cisa.gov/stopransomware/ransomware-guide) them.

An old rule of thumb is **3-2-1**: three copies of the data, on two kinds of storage, one of them elsewhere. [CISA recommends it](https://www.cisa.gov/back-business-data). For each copy, ask what single event or person could destroy it along with the original.

- **Another account**, with its own credentials, to which production can write new files but in which it cannot delete old ones.
- **Immutable storage**, which refuses changes until a date. Amazon S3 Object Lock in [compliance mode](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html) stops any user, including the account's root user, from deleting a protected version before its retention date. [Object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md) covers the store itself.
- **Offline**, on media that no network reaches.
- **Another provider or company**, for the day your account disappears.

### Retention

**Retention** is how long you keep each backup. It limits how old a problem you can undo. Suppose a bad release silently corrupts some records, backups are kept for 35 days, and someone notices after 40. Every backup you hold contains the damage.

A common answer is tiers: every backup for two weeks, one a week for two months, one a month for a year. Google reports choosing [between 30 and 90 days of backups for many services](https://sre.google/sre-book/data-integrity/), depending on tolerance for data loss and on early detection. **Data validation**, a scheduled job that checks business rules (each paid order has a payment), shortens the time to notice, which is as valuable as keeping more.

Longer retention costs storage, and laws about personal data may require deletion. Both belong in the decision.

### What else the restore needs

Data alone does not make a service. A recovery also needs the code and container images, the configuration, the description of the infrastructure, DNS settings, certificates and secrets.

The sharpest case is encryption. An encrypted backup without its key is noise. Keep the key somewhere that survives the same disaster, and separate from the backup itself. Look for circles: the passwords are in a system that needs the database that needs a password. [Security fundamentals](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md) covers keys and secrets.

## Several stores, several moments

A real system keeps data in more than one place: a database, uploaded files, a search index, a cache, a message queue, and records held by other companies such as a payment provider. Each is restored, or not, to its own moment. Restore the database to 10:41 while the rest stays at 11:30 and these appear:

- Payments that succeeded after 10:41 exist at the provider, with no order.
- A table of [idempotency keys](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md) forgets recent requests, so a retry can charge twice.
- An [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) may publish events again.
- Queued messages refer to rows that no longer exist.
- Identifiers handed out after 10:41 may be issued again to different things.
- Files are left without rows, or rows point to files that were deleted.

No restore tool fixes this. Decide in advance which store is the **source of truth**, rebuild derived stores from it (search index, caches), and **reconcile** the rest: compare the two sides and repair the differences. Keeping deleted files for as long as database backups is a cheap way to avoid rows that point at nothing.

## Restore tests

A backup is only proven by restoring it. Google's version of the rule: [no one really wants to make backups; what people really want are restores](https://sre.google/sre-book/data-integrity/).

A **restore test** should be automatic and frequent, and should check more than the exit status:

1. Restore into an isolated machine, using only what would survive the disaster.
2. Start the database and the application's basic queries.
3. Check the content: every expected table exists, row counts are near expected values, the newest record is recent, and business rules hold.
4. Measure the time taken. That is your actual RTO for this step.
5. Alert if the test does not run, not only if it fails.

PostgreSQL's `pg_verifybackup` compares a physical backup with its manifest, the list of files and checksums made with it. Its own documentation says to [still perform test restores](https://www.postgresql.org/docs/18/app-pgverifybackup.html). It checks that the backup is what the server sent, not that the data is what you wanted. Similarly, **data checksums**, [on by default for a new PostgreSQL 18 cluster](https://www.postgresql.org/docs/18/app-initdb.html), detect damage by disks and drivers. A wrong `DELETE` has perfect checksums.

## Recovery strategies

For the loss of a whole site or region, the question is how much of a second copy of the system you keep running. AWS [describes four strategies](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html).

| Strategy | Running at the second site | Time to recover | Cost |
|---|---|---|---|
| Backup and restore | Nothing but the copies | Hours to days | Low |
| Pilot light | Data replicating; servers off | Tens of minutes or more | Low to medium |
| Warm standby | A small working copy | Minutes | Medium to high |
| Multi-site | Full capacity serving or ready | Near zero | Highest |

The times are rough orders of size, not promises. The line between the middle two is that a pilot light [cannot process requests without additional action](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html), while a warm standby can handle traffic at reduced capacity at once. It then has to scale up, which depends on capacity being available when everyone else may be asking for it ([static stability](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md#redundancy-at-every-layer)).

Replicating strategies give a small RPO for the loss of a site. They do nothing for a bad `DELETE`, which travels to the second site. The same AWS paper says that even with several active sites, [backup and recovery are still required](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html). The design of systems that run in several regions, active-passive and active-active, belongs to [geographic distribution](https://sanoy24.github.io/system-design-academy-site/multi-region/index.md).

## Runbooks, decisions and drills

A **runbook** is the written procedure for one recovery, detailed enough for a tired person who did not design the system. It states:

- When to use it, and who may **declare the disaster**. Restoring over live data or moving to another site loses data, so the decision needs a named person and a deputy.
- The commands, in order, with how to check each step.
- Where the backups, keys and credentials are.
- Who tells customers, and how the team coordinates ([incident management](https://sanoy24.github.io/system-design-academy-site/slos-incidents/index.md)).
- How to return to normal.

Keep a copy outside the systems it restores. A runbook in the wiki that is down is not a runbook.

Then **drill** it: have someone else follow it, against a real backup, with a clock running. [Failover drills](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md#after-the-failover-and-before-the-next-one) practise losing a server. A recovery drill practises losing data.

## Build it

You need Docker, and a terminal that runs bash (on Windows, Git Bash). Everything happens inside one throwaway container. Each block sends a script to the container's shell:

```bash
docker run -d --name dr-demo postgres:18 sleep infinity
```

### A server with archiving, and a base backup

This creates a shop with 1,000 orders, archives its WAL to `/tmp/archive`, and takes a physical backup. A real archive is on another machine.

```bash
docker exec -i -u postgres dr-demo bash <<'END'
export PATH=/usr/lib/postgresql/18/bin:$PATH
mkdir /tmp/archive
initdb -D /tmp/prod >/dev/null 2>&1
cat >> /tmp/prod/postgresql.conf <<'CONF'
archive_mode = on
archive_command = 'test ! -f /tmp/archive/%f && cp %p /tmp/archive/%f'
summarize_wal = on
CONF
pg_ctl -D /tmp/prod -l /tmp/prod.log start >/dev/null
createdb shop
psql -q -d shop <<'SQL'
CREATE TABLE orders (id serial PRIMARY KEY, total int NOT NULL);
INSERT INTO orders (total) SELECT 10 FROM generate_series(1, 1000);
SQL
pg_basebackup -D /tmp/full -c fast
pg_verifybackup /tmp/full
END
```

```text
backup successfully verified
```

### The mistake

200 more orders arrive after the backup. The script notes the time, deletes everything, and then 5 new orders arrive, as they would in real life:

```bash
docker exec -i -u postgres dr-demo bash <<'END'
psql -d shop <<'SQL'
INSERT INTO orders (total) SELECT 20 FROM generate_series(1, 200);
SELECT count(*) AS before_mistake FROM orders;
SQL
psql -d shop -Atc "SELECT clock_timestamp()" > /tmp/target_time
psql -d shop <<'SQL'
DELETE FROM orders;
INSERT INTO orders (total) SELECT 30 FROM generate_series(1, 5);
SELECT count(*) AS after_mistake FROM orders;
SQL
END
```

```text
INSERT 0 200
 before_mistake 
----------------
           1200
(1 row)

DELETE 1200
INSERT 0 5
 after_mistake 
---------------
             5
(1 row)
```

In a real incident nobody noted the time for you. You find it in logs, or you create a named mark before a risky change with `pg_create_restore_point`.

### First attempt: the log that was never archived

Now recover, **beside** production and not over it. The script copies the backup, tells the copy where the archive is and when to stop, and marks it for recovery with `recovery.signal`:

```bash
docker exec -i -u postgres dr-demo bash <<'END'
export PATH=/usr/lib/postgresql/18/bin:$PATH
cp -a /tmp/full /tmp/restore
cat >> /tmp/restore/postgresql.conf <<CONF
port = 5433
archive_mode = off
restore_command = 'cp /tmp/archive/%f %p'
recovery_target_time = '$(cat /tmp/target_time)'
recovery_target_action = 'promote'
CONF
touch /tmp/restore/recovery.signal
pg_ctl -D /tmp/restore -l /tmp/restore.log start >/dev/null ||
  grep -E "FATAL|consistent" /tmp/restore.log
END
```

The times and the process number vary:

```text
pg_ctl: could not start server
Examine the log output.
2026-12-26 07:39:14.828 UTC [98] LOG:  consistent recovery state reached at 0/2000120
2026-12-26 07:39:14.831 UTC [98] FATAL:  recovery ended before configured recovery target was reached
```

The segment holding the orders, the mistake and the new rows was not full, so it was never archived. PostgreSQL will not pretend: with a target set, [recovery that ends before the target is a fatal error](https://www.postgresql.org/docs/18/runtime-config-wal.html).

Here the primary is still alive, so you can ask it to close the segment. Had the server burned, those changes would be gone. That is the RPO of segment archiving, visible.

Two settings in that script matter. `archive_mode = off` stops the copy from writing into production's archive. `recovery_target_action` is set because the default, [`pause`](https://www.postgresql.org/docs/18/runtime-config-wal.html), leaves the server waiting for you.

### Second attempt, and bringing the rows back

Close the segment, discard the failed copy, and then **run the previous block again**:

```bash
docker exec -i -u postgres dr-demo bash <<'END'
psql -d shop -Atc "SELECT pg_switch_wal()" >/dev/null
sleep 2
rm -r /tmp/restore
END
```

This time it prints nothing and starts. Production holds 5 new orders that the recovered copy does not, so overwriting production would lose them. Copy only the missing rows back:

```bash
docker exec -i -u postgres dr-demo bash <<'END'
psql -p 5433 -d shop -Atc "SELECT count(*) FROM orders"
psql -p 5433 -d shop -Atc "COPY orders TO STDOUT" |
  psql -p 5432 -d shop -c "COPY orders FROM STDIN"
psql -d shop -c "SELECT total, count(*) FROM orders
                 GROUP BY total ORDER BY total"
END
```

```text
1200
COPY 1200
 total | count 
-------+-------
    10 |  1000
    20 |   200
    30 |     5
(3 rows)
```

All 1,205 orders are there. This was easy because the new rows had new identifiers and nothing else depended on the deleted ones. With foreign keys, updates to the same rows or triggers, merging takes real care. Note also that a data-only `pg_dump` of a table sets its ID sequence as well, which can move production's sequence backwards. `COPY` of the rows does not touch it.

### A restore that succeeds and is missing data

Take a new backup, write three batches of orders into three segments, then lose the middle segment from a copy of the archive. Recover as far as possible, with no target:

```bash
docker exec -i -u postgres dr-demo bash <<'END'
export PATH=/usr/lib/postgresql/18/bin:$PATH
pg_basebackup -D /tmp/full2 -c fast
for total in 41 42 43; do
  psql -d shop -Atc "SELECT pg_walfile_name(pg_current_wal_lsn())" \
    > /tmp/segment_$total
  psql -d shop -qc "INSERT INTO orders (total)
                    SELECT $total FROM generate_series(1, 100)"
  psql -d shop -Atc "SELECT pg_switch_wal()" >/dev/null
done
sleep 2
cp -r /tmp/archive /tmp/damaged
rm /tmp/damaged/$(cat /tmp/segment_42)

pg_verifybackup /tmp/full2
cp -a /tmp/full2 /tmp/restore2
cat >> /tmp/restore2/postgresql.conf <<CONF
port = 5434
archive_mode = off
restore_command = 'cp /tmp/damaged/%f %p'
CONF
touch /tmp/restore2/recovery.signal
pg_ctl -D /tmp/restore2 -l /tmp/restore2.log start >/dev/null
sleep 2
for port in 5432 5434; do
  echo "port $port"
  psql -p $port -d shop -Atc "SELECT total, count(*) FROM orders
      WHERE total > 40 GROUP BY total ORDER BY total"
done
pg_ctl -D /tmp/restore2 stop >/dev/null
END
```

```text
backup successfully verified
port 5432
41|100
42|100
43|100
port 5434
41|100
```

The backup verified. The server recovered, opened and answered queries. Two batches are gone, including one whose segment is still in the archive, because replay cannot skip a hole. A missing file is how recovery normally learns that it has reached the end, so [it is not treated as an error](https://www.postgresql.org/docs/18/continuous-archiving.html). Only comparing the content with what you expect finds this.

### Incremental backup

```bash
docker exec -i -u postgres dr-demo bash <<'END'
export PATH=/usr/lib/postgresql/18/bin:$PATH
pg_basebackup -D /tmp/incr -c fast \
  --incremental=/tmp/full2/backup_manifest
du -sh /tmp/full2 /tmp/incr
pg_combinebackup /tmp/full2 /tmp/incr -o /tmp/combined
pg_verifybackup /tmp/combined
rm /tmp/combined/global/pg_control
pg_verifybackup /tmp/combined
echo "exit status $?"
END
```

The sizes vary a little:

```text
47M	/tmp/full2
24M	/tmp/incr
backup successfully verified
pg_verifybackup: error: "global/pg_control" is present in the manifest but not on disk
exit status 1
```

In a database this tiny, much of the incremental is WAL and small files, so the saving is modest. The last lines show what `pg_verifybackup` is good at: a damaged backup.

### Two jobs that report success

The team adds a `billing` schema. The nightly job was written before that, and lists the schemas to dump. A second job has a typo in the database name:

```bash
docker exec -i -u postgres dr-demo bash <<'END'
export PATH=/usr/lib/postgresql/18/bin:$PATH
psql -q -d shop <<'SQL'
CREATE SCHEMA billing;
CREATE TABLE billing.invoice (order_id int, cents int);
INSERT INTO billing.invoice SELECT id, total * 100 FROM orders;
SQL
echo "--- job 1: a typo in the database name"
pg_dump -d shopp | gzip > /tmp/night1.sql.gz
echo "job exit status $?"
ls -l /tmp/night1.sql.gz | awk '{print "file size", $5, "bytes"}'

echo "--- job 2: an old list of schemas"
pg_dump -d shop -n public -Fc -f /tmp/night2.dump
echo "job exit status $?"
initdb -D /tmp/check >/dev/null 2>&1
pg_ctl -D /tmp/check -o "-p 5435" -l /tmp/check.log start >/dev/null
createdb -p 5435 shop
pg_restore -p 5435 -d shop --clean --if-exists /tmp/night2.dump
echo "restore exit status $?"

echo "--- compare the contents"
count() {
  where="schemaname NOT IN ('pg_catalog', 'information_schema')"
  for t in $(psql -p $1 -d shop -Atc "SELECT schemaname || '.' ||
      tablename FROM pg_tables WHERE $where ORDER BY 1"); do
    echo "$t $(psql -p $1 -d shop -Atc "SELECT count(*) FROM $t")"
  done
}
count 5432 > /tmp/live.txt
count 5435 > /tmp/restored.txt
diff /tmp/live.txt /tmp/restored.txt && echo same || echo DIFFERENT
pg_ctl -D /tmp/check stop >/dev/null
END
```

```text
--- job 1: a typo in the database name
pg_dump: error: connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed: FATAL:  database "shopp" does not exist
job exit status 0
file size 20 bytes
--- job 2: an old list of schemas
job exit status 0
restore exit status 0
--- compare the contents
1d0
< billing.invoice 1505
DIFFERENT
```

Job 1 failed and reported success, because a shell pipeline returns the status of its **last** command, here `gzip`. Use `set -o pipefail` in bash, and check the size. Job 2 did exactly what it was told, and every exit status is honest. Only the comparison shows that 1,505 invoices were never saved.

When you finish, remove the container with `docker rm -f dr-demo`.

## Worked example: a shop with four stores

A shop has a 2 TB order database, uploaded product images, a search index and a payment provider. The business says: lose at most 1 minute of orders, and be back within 4 hours. Speeds below are examples; measure your own. Save this as `rto.py`:

```python
"""How long does a restore take? Every speed here is an example."""
SIZE_GB = 2000          # size of the database
WAL_GB_PER_DAY = 100    # log written each day
REPLAY_MB_S = 60        # speed of replaying the log
FIXED_MIN = {"notice": 15, "decide": 30, "check": 30, "redirect": 15}


def hours(gigabytes, mb_per_second):
    return gigabytes * 1000 / mb_per_second / 3600


def recovery(fetch_mb_s, days_of_log):
    """Worst case: the fault is just before the next full backup."""
    fetch = hours(SIZE_GB, fetch_mb_s) if fetch_mb_s else 0.0
    replay = hours(WAL_GB_PER_DAY * days_of_log, REPLAY_MB_S)
    other = sum(FIXED_MIN.values()) / 60
    return fetch, replay, other


plans = [
    ("weekly full, 250 MB/s", 250, 7),
    ("daily full, 250 MB/s", 250, 1),
    ("daily full, 1000 MB/s", 1000, 1),
    ("copy already restored daily", None, 1),
]
print(f"{'plan':30}{'fetch':>7}{'replay':>8}{'other':>7}{'total':>8}")
for name, speed, days in plans:
    fetch, replay, other = recovery(speed, days)
    total = fetch + replay + other
    print(f"{name:30}{fetch:6.1f}h{replay:7.1f}h"
          f"{other:6.1f}h{total:7.1f}h")
```

```text
plan                            fetch  replay  other   total
weekly full, 250 MB/s            2.2h    3.2h   1.5h    7.0h
daily full, 250 MB/s             2.2h    0.5h   1.5h    4.2h
daily full, 1000 MB/s            0.6h    0.5h   1.5h    2.5h
copy already restored daily      0.0h    0.5h   1.5h    2.0h
```

Now decide.

**The RTO.** Weekly full backups miss it by hours, mostly in replay. Daily full backups still miss it slightly. A faster restore path meets it with room. The last row keeps a machine that restores last night's backup every day and waits: no fetch at recovery time, and a restore test for free. It costs a second database server.

**The RPO.** One minute rules out relying on full segments. Set `archive_timeout`, or better, stream the WAL continuously to the other account.

**The orders.** Daily full backup, continuous WAL, both copied to a separate account with immutable retention: daily for 35 days, monthly for a year.

**The images.** Object versioning, and deleted versions kept at least as long as the database backups, so that a restored row still finds its file.

**The search index.** No backup. Rebuild from the database, and measure how long that takes; if it is more than 4 hours, the shop must be able to run with a simpler search meanwhile.

**The payments.** After any restore, fetch the provider's list of charges since the target time and create the missing orders. Write this script now, not during the incident.

**The mistake case.** For a single bad `DELETE`, restore beside production and copy rows back, as above. The full outage may then be nothing but one broken feature.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| Frequent full backups | Short replay | Storage, load on the source |
| Incremental backups | Small and quick to take | Longer chain, a merge step |
| Logical dumps | Portable, one table at a time | Slow restore, no PITR |
| Immutable copies | Survive a stolen account | Cannot delete early, even if you must |
| Long retention | Old corruption recoverable | Cost, privacy duties |
| Warm standby site | Minutes, not hours | Roughly a second system to run |

**When is a long RTO right?** When the business can wait and says so in writing. An internal tool that can be down for two days needs a daily backup held elsewhere and a restore tested each quarter, not a second region. What should not be traded away is that a usable copy exists, outside the reach of the failure it protects against. A long RTO is a decision; an untested backup is an accident waiting.

Managed databases take the backups for you, and you still choose the retention, keep a copy outside the account and test the restore.

## In real systems

**GitLab, January 2017.** An engineer removed the data directory of the primary database by mistake. The `pg_dump` backups turned out not to exist: the job ran version 9.2 tools against a 9.6 database, and the failure emails were rejected. The team restored from a disk snapshot made about six hours earlier for another purpose. GitLab estimated the loss at [roughly 5,000 projects, 5,000 comments and 700 new user accounts](https://about.gitlab.com/blog/postmortem-of-database-outage-of-january-31/), and copying the data back took around 18 hours on slow disks. Its report notes that nobody owned the testing of the backups.

**Atlassian, April 2022.** A maintenance script deleted entire customer sites: [883 sites of 775 customers](https://www.atlassian.com/blog/atlassian-engineering/post-incident-review-april-2022-outage). Backups existed and met the one-hour RPO. But the customers shared data stores with others, and Atlassian could not restore a large set of them automatically, so for some the outage lasted up to 14 days. Restoring **part** of a system is a different procedure from restoring all of it.

**UniSuper on Google Cloud, May 2024.** A parameter left blank in an internal Google tool gave a customer's private cloud a fixed term, after which it was deleted. Google writes that backups in Cloud Storage in the same region were not affected and, [along with third party backup software, were instrumental](https://cloud.google.com/blog/products/infrastructure/details-of-google-cloud-gcve-incident/) in the restoration.

**Code Spaces, June 2014.** An attacker got into this code hosting company's cloud control panel and deleted resources. The company said that [most of its data, backups, machine configurations and offsite backups were partially or completely deleted](https://www.pcworld.com/article/439918/hacker-puts-full-redundancy-codehosting-firm-out-of-business.html). The copies were within reach of the same login.

**Google.** Its data integrity chapter describes a 2011 Gmail loss recovered partly from [offline tape backups](https://sre.google/sre-book/data-integrity/), a layer that software bugs could not reach.

## Common mistakes

**Calling a replica a backup.** It receives the mistake within moments.

**Watching the job instead of the backup.** An exit status of 0 can come from `gzip`.

**Alerts that can fail silently.** GitLab's failure emails were rejected. Alert when a successful restore test is missing.

**Backups in the same account as production.** One stolen password destroys both.

**Restoring over the damaged database.** You destroy the evidence and every change made since the target. Restore beside it.

**Forgetting keys, configuration and the runbook.** The data is safe and nobody can use it.

**Timing a restore of a small test database.** Restore time grows with size.

## Exercises

### 1. What is the real RPO?

A system takes a full backup at 02:00 and archives WAL segments with no `archive_timeout`. At night it writes about 4 MB of WAL an hour. The server's disk dies at 05:00. What is lost?

<details><summary>Solution</summary>

About 12 MB were written since 02:00, less than one 16 MB segment. If no segment has been completed since the backup, those three hours exist only on the dead disk. (The backup itself forces a segment switch, so what preceded it is safe.) The RPO is not "the archive interval" but the time since the last archived segment. Set `archive_timeout`, or stream the log.

</details>

### 2. Choose a retention

Validation runs weekly. A corruption takes at most one week to be detected by it, and the team needs up to two more weeks to understand it and decide. How long must daily backups be kept, at least? What does the answer assume?

<details><summary>Solution</summary>

At least three weeks, plus a margin, so for example 35 days. It assumes validation catches this kind of corruption at all. A rule nobody wrote catches nothing, and a customer may report it months later. That is why a thinner tier of monthly copies is kept for longer.

</details>

### 3. Cut the recovery time

In `rto.py`, weekly full backups take 7.0 hours. Change the fetch speed for that plan: can any speed bring it under 4 hours? Which change does?

<details><summary>Solution</summary>

No. With an infinite fetch speed the total is still 3.2 + 1.5 = 4.7 hours. The replay of seven days of log dominates. Make full backups more often (daily gives 0.5 h of replay), use incrementals to shorten the log to replay, or replay faster. Measure which part is largest before buying hardware.

</details>

### 4. Catch the hole

The restore test of a system compares row counts with yesterday's counts and passes if they are within 10%. Why would it miss the damaged archive in the demonstration, and what would catch it?

<details><summary>Solution</summary>

Losing the last batches changes the count only slightly, so it stays within 10%. Check **freshness**: write a heartbeat row with the current time every minute in production, and require the restored database's newest heartbeat to be close to the moment the test expects to have recovered to. A hole anywhere before that moment stops replay early, and the heartbeat is old.

</details>

## Check your understanding

```quiz
? A bad `UPDATE` changes every price. Which of these can give back the old prices?
+ A base backup plus archived WAL :: Yes. Replay stops before the change, so the old values are there.
- A synchronous standby in another zone :: It applied the update as part of the same commit.
- Failing over to an asynchronous standby :: It applies the update moments later, so this helps only by luck, if at all.
- `pg_verifybackup` on last night's backup :: It checks a backup's files. It restores nothing.
@ backups and replicas

? Orders must lose at most 1 minute. WAL segments are archived when full, and traffic at night is very low. What is the gap?
% Scenario
+ Hours of changes can be unarchived :: Yes. A forced switch or continuous streaming is needed.
- Archived segments are too large to restore within the time :: Size affects recovery time, not how much is lost.
- A backup cannot be restored at night :: The time of day does not affect a restore.
- Low traffic means there is nothing to lose :: A few orders are still orders.
@ recovery point objective

? A restore takes 5 hours: 4 hours of log replay and 1 hour of fetching. Which change helps most?
% Trade-off
- Double the network speed :: It saves half an hour of a five-hour total.
+ Take full backups more often :: Yes. Less log accumulates between backups, so replay shrinks.
- Keep backups for a longer period :: Retention does not change how much log follows the latest backup.
- Add a second standby :: A standby does not shorten a restore.
@ recovery time objective

? A recovery with a target time stops with "recovery ended before configured recovery target was reached". What is the likeliest cause?
% Debugging
- The base backup files are corrupt :: That tends to fail earlier, before a consistent state is reached.
+ Part of the log is not archived :: Yes. A segment is missing or was never archived.
- The target time is in the past :: Point-in-time targets are always in the past.
- `recovery_target_action` is set to pause :: That takes effect after the target is reached.
@ point-in-time recovery

? Why did the job `pg_dump ... | gzip` report success although the dump failed?
% Debugging
- `gzip` repaired the output :: It only compressed what it received, which was nothing.
- `pg_dump` returns 0 for a missing database :: It returns an error, and printed one.
+ A pipeline reports the status of its last command :: Yes. `gzip` succeeded. Set `pipefail`.
- The file was larger than zero bytes :: File size does not set the exit status.
@ restore tests

? Which copy survives an attacker who holds the production administrator's password?
- A nightly dump in a bucket that the administrator manages :: Whoever holds the password can delete it.
- A replica in another region under the same account :: The same login controls it.
+ An immutable copy elsewhere :: Yes. Other credentials, and deletion refused until the date.
- A snapshot on the database server itself :: It dies with the server or with the administrator's access.
@ protected copies

? A database is restored to 10:41 at 11:30. Which problem will a restore test of the database alone not reveal?
% Design challenge
+ Charges with no order :: Yes. The other side of the disagreement is outside the database.
- A missing table :: A content check of the database finds that.
- A damaged data file :: Starting and querying the restored copy finds that.
- A newest order older than expected :: A freshness check finds that.
@ consistency across stores

? Why is "the backup job succeeded" weak evidence that you can recover?
= The job's status shows that a command ended without error. It does not show that the file is complete, holds everything needed, can be read, has its keys, or restores within the time allowed. Only restoring it and checking the content shows that.
! List what must be true between the job ending and users being served.
@ restore tests

? A company keeps a warm standby in a second region and proposes to stop taking backups. What would you say?
% Design challenge
= The standby protects against losing a site. It copies deletions, corruption and, under the same credentials, an attacker's actions. Backups with history, kept out of reach, are still needed, and their restore must still be tested.
! Which disasters travel along the replication stream?
@ recovery strategies
```

## Summary

- A **replica** copies mistakes. A **backup** is a copy from the past. Disasters differ, and each needs its own defence.
- **RPO** is the data you may lose, **RTO** the time you may be down. Set them per kind of data, and count noticing and deciding in the RTO.
- **Point-in-time recovery** replays archived WAL onto a base backup. Unarchived segments are lost, and a hole ends replay, silently if there is no target.
- Keep copies **out of reach**: other account, immutable, offline. Keep them long enough to outlast late discovery, along with the keys.
- Several stores restore to different moments. Plan **reconciliation**.
- A **restore test** checks content and freshness, and measures time.
- From **backup and restore** to **multi-site**, more money buys less recovery time. None removes the need for backups.

A disaster is the large failure. Far more often one dependency becomes slow or starts failing, and the question is how to stop it dragging everything else down. That is [circuit breakers, bulkheads and degradation](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md).

## Mastery checklist

```checklist
I can say which disasters a replica does and does not protect against
I can set and justify an RPO and RTO for different kinds of data
I can estimate a restore time and name its largest part
I can recover a PostgreSQL database to a moment before a mistake
I can explain why a restore can succeed and still lack data
I can design copies that survive a stolen administrator account
I can write a restore test that checks content and freshness
I can choose a recovery strategy and state its cost
```
