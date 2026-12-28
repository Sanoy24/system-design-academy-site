# SLOs and Incident Management

> Define a service-level indicator, set an objective, turn it into an error budget, and build burn rate alerts that are neither noisy nor late.

Source: https://sanoy24.github.io/system-design-academy-site/slos-incidents/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Decide in numbers how much failure is acceptable. What is left of it tells you whether to ship or to repair.

At the monthly review, the operations lead reports 99.95% uptime. The support lead reports that customers could not pay for most of a lunch hour. The product manager wants to know whether the team may ship the big change on Friday.

All three are talking about the same month. Uptime does not say whether customers could pay. Neither number says how much failure is acceptable, so the Friday question becomes an argument that the loudest person wins.

This chapter is about turning "reliable enough" into a number that everyone agreed to in advance, using it to decide when to wake someone, and knowing what that person does next.

## What you will learn

By the end of this chapter you should be able to:

- Define a service-level indicator as good events over valid events, and choose where to measure it.
- Set an objective with a window, and work out its error budget in requests and in minutes.
- Explain how an agreement with customers differs from an internal objective.
- Compute burn rates and build alerts from them that are neither noisy nor late.
- Work out what your dependencies leave of your budget.
- Run an incident with clear roles, and write a blameless review of it.

You need [metrics, logs and traces](https://sanoy24.github.io/system-design-academy-site/observability/index.md) and [containing failure](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md). [Reliability basics](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md) introduced nines, MTTR and [availability in series](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md#composing-availability); this chapter goes further with each.

## A monthly spending allowance

A household gives itself 300 a month for eating out. Spending some of it is fine: that is what it is for. Spending none suggests they are being too careful. What matters is the **pace**. 10 a day lasts exactly the month. 100 on the first evening is worth a conversation. 30 every day is not dramatic on any one day, but the money is gone on the tenth.

An error budget works the same way. It is an amount of failure you have agreed to spend, and you watch the pace.

The comparison is weak in two ways. Money is spent on purpose, while most failures are not. And a monthly allowance resets on the first day, whereas many error budgets use a moving window that never resets.

## Indicators: what you measure

A **service-level indicator**, or **SLI**, is a number that says how well the service is doing from a user's point of view. Google's SRE Workbook recommends writing it as [the number of good events divided by the total number of events](https://sre.google/workbook/implementing-slos/):

> SLI = good events / valid events

A **valid** event is one that should count. Health checks and load tests are usually excluded. A request that the client formed wrongly (a `400`) is often counted as good or excluded, but be careful: if a bad release starts rejecting correct requests with `400`, that rule hides the outage.

The ratio form has a practical virtue. 100% means nothing is broken, 0% means nothing works, and every indicator reads the same way.

| Kind | A good event is | Suits |
|---|---|---|
| Availability | A request that got a successful answer | APIs, pages |
| Latency | A request answered within 300 ms | Anything a person waits for |
| Freshness | A read of data updated recently enough | Caches, feeds, pipelines |
| Correctness | A record that came out with the right value | Pipelines, billing |

The 300 ms is an example. Notice how latency is expressed: not as an average and not as a percentile to be met, but as the **share of requests under a threshold**. That can be added up across servers and hours, and it uses up a budget like any other failure. An average cannot: it lets a few very slow requests [hide among many fast ones](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md#averages-hide-the-pain). Often two thresholds are useful, such as 90% under 100 ms and 99% under 1 s.

### Where to measure

The same service has different numbers at different points.

| Measured at | Sees | Misses |
|---|---|---|
| The server itself | Its own errors, detail | Requests that never arrived |
| The load balancer | Every request it forwards | The network beyond it |
| The client (app, browser) | What the user got | Hard to collect, noisy |
| Synthetic probe | Outages with no traffic | What real users do |

A **synthetic probe** is a script that uses the service on a schedule. If every server is down, the servers report no errors, because they report nothing. Measure as close to the user as you can manage. The load balancer is a common, cheap starting point.

### Counting requests or counting time

A **request-based** SLI counts requests. A **window-based** SLI cuts time into slices, marks each slice good or bad, and counts good slices. "Uptime" is the window-based kind. This program compares them on one day with little traffic at night and much in the daytime. Save it as `sli.py`:

```python
def day(outage_hour=None, steady=0.0):
    """One day as (requests, failed) for each of its 1,440 minutes."""
    minutes = []
    for m in range(1440):
        rate = 20 if m < 7 * 60 else 500       # requests per second
        total = rate * 60
        down = (outage_hour is not None
                and 0 <= m - outage_hour * 60 < 30)
        failed = total if down else round(total * steady)
        minutes.append((total, failed))
    return minutes


def by_request(minutes):
    total = sum(t for t, _ in minutes)
    return 1 - sum(b for _, b in minutes) / total


def by_window(minutes, limit=0.01):
    """A minute is good if fewer than 1% of its requests failed."""
    return sum(b / t < limit for t, b in minutes) / len(minutes)


print(f"{'one day with':<28}{'by request':>12}{'by minute':>12}")
for name, minutes in [
        ("30 min outage at 03:00", day(outage_hour=3)),
        ("30 min outage at 13:00", day(outage_hour=13)),
        ("0.9% failures all day", day(steady=0.009))]:
    print(f"{name:<28}{by_request(minutes):>12.3%}"
          f"{by_window(minutes):>12.3%}")
```

```text
one day with                  by request   by minute
30 min outage at 03:00           99.884%     97.917%
30 min outage at 13:00           97.106%     97.917%
0.9% failures all day            99.100%    100.000%
```

The two outages are equal by the clock: 97.917% either way. By requests, the daytime one is 25 times worse, because 25 times as many people were turned away. The last row is stranger. Almost 1 request in 100 fails all day, and the minute-based number is a perfect 100%, because no minute crossed the 1% line.

Neither is wrong. They answer different questions. Requests weigh each user's attempt equally and suit busy services. Time slices weigh each moment equally, and suit cases where traffic is low or uneven, or where the promise itself is about time. State which one you mean. "99.9%" alone does not.

## Objectives: what you aim for

A **service-level objective**, or **SLO**, is a target for an SLI over a **window**:

> 99.9% of valid checkout requests succeed, over the last 30 days.

All three parts matter: the indicator, the target and the window.

A **rolling window** looks back a fixed length from now. It matches memory: users do not forgive an outage because a new month began. A **calendar window** (this month, this quarter) is easy to report and matches contracts, but the budget jumps back to full on the first day, and a disaster on the 30th is forgotten on the 1st. A rolling window of four weeks has a small advantage over 30 days: it always holds the same number of weekends.

### Choosing the target

Do not pick 100%. Google's SRE book argues that [100% is the wrong target](https://sre.google/sre-book/embracing-risk/) for most services: the user's own phone and network fail more often than a very reliable service, so users cannot see the last fraction, and reaching it costs a great deal. It also forbids change, since every release carries risk.

Start from what users need and from what the service does now. If it achieves 99.95% and nobody complains, 99.9% is a reasonable first target. A target the service misses every week teaches people to ignore it. One far below what it delivers is also a trap: users come to depend on the real behaviour. Google's lock service, Chubby, was so reliable that teams built as if it never failed, so its owners [added planned outages](https://sre.google/sre-book/service-level-objectives/) to flush out those assumptions.

Give each important user journey its own objective, and keep the number small. An SLO that no decision depends on is decoration.

## Agreements: what you owe

A **service-level agreement**, or **SLA**, is a promise to customers with a consequence if it is broken, usually money back. The SRE book gives a test: [if there is no explicit consequence, then you are almost certainly looking at an SLO](https://sre.google/sre-book/service-level-objectives/).

An SLA should be **looser** than the internal SLO, so that you learn of trouble and act before you owe anything.

Read the definitions in an SLA, not just the number. At the time of writing, the [Amazon S3 SLA](https://aws.amazon.com/s3/sla/) gives a service credit of 10% of the month's charges for that storage when the monthly uptime of S3 Standard is below 99.9% but at least 99.0%, 25% below 99.0% down to 95.0%, and 100% below 95.0%. The uptime is computed from the [average of the error rates of each 5-minute interval](https://aws.amazon.com/s3/sla/), and an interval with no requests counts as error-free. That is a window-based rule, so your own request-based figure can differ from it. The customer has to claim the credit, with logs, within a stated time. A credit is also far smaller than the loss an outage can cause you, so an SLA is not a substitute for your own [redundancy](https://sanoy24.github.io/system-design-academy-site/high-availability/index.md).

## The error budget

If the objective is 99.9% good, then 0.1% may be bad. That allowance is the **error budget**: 100% minus the SLO.

For 30 days and an average of 200 requests a second (example numbers):

```text
requests in the window   200 x 86,400 x 30  = 518,400,000
budget at 99.9%          0.1% of that       =     518,400 failures
as full-outage time      0.1% of 30 days    =        43.2 minutes
```

The last line needs care. 43.2 minutes is the budget only if it is spent as a **total** outage at **average** traffic. If 1% of requests fail, the same budget lasts 100 times as long, 3 days. If everything fails at a peak of twice the average, it lasts 21.6 minutes. With a request-based SLO, count requests. Use minutes for intuition only.

The budget turns an argument into a rule. While some budget is left, the team ships. When it is gone, something changes. Write down what, **before** it happens, in an **error budget policy** agreed by developers, operations and whoever owns the product. Google's [example policy](https://sre.google/workbook/error-budget-policy/) says, in short:

- While the service meets its SLO, releases go on as usual.
- When the budget for the last four weeks is exceeded, changes and releases stop, except for the most urgent fixes and security fixes, until the service is back within its SLO.
- A single incident that uses more than 20% of the budget requires a postmortem (explained below).
- Disagreements go to a named senior person.

It also lists exceptions, such as an outage caused by another team, and says that the policy is not a punishment. Without agreement on this in advance, an SLO is a graph.

## Dependencies spend your budget

Your service calls others. If checkout needs a database, a payment provider and an inventory service to answer, and each succeeds 99.9% of the time with independent failures, then their product is 0.999³ = 99.70%. Checkout cannot offer 99.9%: its dependencies alone use **three times** its budget, before its own code fails once.

```mermaid
flowchart TB
  C["checkout: target 99.9%"] --> A["database: 99.95%"]
  C --> B["payments: 99.9%"]
  C --> D["recommendations: 99%"]
```

1. Recommendations are a **soft dependency**: if the call fails, checkout shows the page without them. With a [timeout and a fallback](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md#graceful-degradation), their 99% does not enter the sum.
2. The database is a **hard dependency** with 0.05% bad, half of checkout's 0.1%.
3. Payments are hard, with 0.1% bad, the **whole** budget.
4. Together the two allow 0.15% failure. The target is impossible as designed.

The honest choices are to lower the target, or to change the design: retry payments that are [safe to retry](https://sanoy24.github.io/system-design-academy-site/failure-handling/index.md), accept the order and charge later from a queue, or add a second provider. Each removes some of a dependency's failures from the user's view.

Two cautions. The multiplication assumes independent failures, and [shared causes](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md) break that assumption. And a provider's SLA is a refund rule, not a forecast: use what you **measure** from your side of the call.

## Burn rate: the pace of spending

An alert on "error share above 0.1%" sounds right for a 99.9% SLO. It fires on every short blip, including ones that use a ten-thousandth of the budget. Alerting after the budget is gone is too late. What should wake a person is **fast spending**.

The **burn rate** is how fast the budget is being used, compared with a pace that would use exactly all of it in the window:

```text
burn rate = observed error share / (1 - SLO)
```

With a 99.9% SLO, an error share of 0.1% is burn rate 1. A share of 1.44% is burn rate 14.4. A total outage is burn rate 1,000.

The share of the whole budget used by burning at rate `b` for time `t`, in a window of length `W`, is `b × t / W`. For 30 days, or 720 hours, this gives the numbers in Google's [alerting chapter](https://sre.google/workbook/alerting-on-slos/):

```text
2% of budget in 1 hour    ->  0.02 x 720 / 1  = 14.4
5% of budget in 6 hours   ->  0.05 x 720 / 6  =  6
10% of budget in 3 days   ->  0.10 x 720 / 72 =  1
```

The workbook recommends these as starting points:

| Response | Long window | Short window | Burn rate |
|---|---|---|---|
| Page | 1 hour | 5 minutes | 14.4 |
| Page | 6 hours | 30 minutes | 6 |
| Ticket | 3 days | 6 hours | 1 |

Each rule fires only when **both** windows are above the threshold. The long window shows that enough budget has gone to matter. The short window, a twelfth of the long one, shows that it is **still happening**, so the alert stops soon after the problem does.

A simpler idea is to require the condition to last, using `for: 1h`. The workbook [does not recommend durations](https://sre.google/workbook/alerting-on-slos/) here: a total outage would wait as long as a tiny one, and a problem that comes and goes keeps resetting the timer.

In Prometheus, the first page rule reads:

```text
( sum(rate(http_errors_total[1h]))
  / sum(rate(http_requests_total[1h])) > 14.4 * 0.001
and
  sum(rate(http_errors_total[5m]))
  / sum(rate(http_requests_total[5m])) > 14.4 * 0.001 )
```

These factors assume a 30-day window. For a 28-day window, or another target, recompute them.

The time to fire follows too. An error share `e` that starts suddenly crosses the long window's threshold after `long window × threshold / e`. For a total outage and the 1-hour rule, that is 60 × 0.0144 = 0.9 minutes. For a 5% failure, 17 minutes.

### Simulate it

This program builds 30 days of minute-by-minute traffic with three incidents and 28 harmless two-minute blips, then runs three alert rules over it. Save it as `burnrate.py`:

```python
SLO = 0.999
DAY = 1440
TOTAL = 6000                      # requests per minute, 100 a second
BUDGET = TOTAL * 30 * DAY * (1 - SLO)

bad = [1] * (30 * DAY)            # background: about 0.02% fail


def incident(day, minutes, share):
    start = day * DAY
    for m in range(start, start + minutes):
        bad[m] = round(TOTAL * share)
    return start, start + minutes


incidents = {
    "total outage, 10 min": incident(3, 10, 1.0),
    "5% errors, 2 hours": incident(7, 120, 0.05),
    "0.4% errors, 3 days": incident(12, 3 * DAY, 0.004),
}
blips = [incident(18, 0, 0)[0] + i * 500 for i in range(28)]
for start in blips:               # harmless: 2 minutes of 3% errors
    bad[start:start + 2] = [180, 180]

sums = [0]
for b in bad:
    sums.append(sums[-1] + b)


def ratio(now, window):
    """Error ratio of the `window` minutes ending at minute now."""
    first = max(0, now + 1 - window)
    return (sums[now + 1] - sums[first]) / (TOTAL * window)


def over(now, window, burn):
    return ratio(now, window) > burn * (1 - SLO)


RULES = {
    "naive: 10 min above 0.1%": lambda t: over(t, 10, 1),
    "page: 14.4x (1h+5m) or 6x (6h+30m)": lambda t: (
        over(t, 60, 14.4) and over(t, 5, 14.4)
        or over(t, 360, 6) and over(t, 30, 6)),
    "ticket: 1x (3d+6h)": lambda t: (
        over(t, 3 * DAY, 1) and over(t, 360, 1)),
}

for name, rule in RULES.items():
    on = [rule(t) for t in range(len(bad))]
    raised = sum(on[t] and not on[t - 1] for t in range(len(on)))
    print(f"{name}\n  alerts raised in 30 days: {raised}")
    for label, (start, end) in incidents.items():
        after = range(start, end + DAY)
        first = next((t for t in after if on[t]), None)
        if first is None:
            print(f"  {label:<22}not detected")
            continue
        last = first
        while last + 1 < len(bad) and on[last + 1]:
            last += 1
        spent = (sums[first + 1] - sums[start]) / BUDGET
        late = max(0, last + 1 - end)
        print(f"  {label:<22}at {first - start + 1:>3} min, "
              f"{spent:5.1%} spent, on {late:>3} min after")
    print()

print("budget used by each, out of the whole 30 days")
for label, (start, end) in incidents.items():
    used = (sums[end] - sums[start]) / BUDGET
    print(f"  {label:<22}{used:6.1%}")
```

```text
naive: 10 min above 0.1%
  alerts raised in 30 days: 31
  total outage, 10 min  at   1 min,  2.3% spent, on   9 min after
  5% errors, 2 hours    at   1 min,  0.1% spent, on   9 min after
  0.4% errors, 3 days   at   3 min,  0.0% spent, on   7 min after

page: 14.4x (1h+5m) or 6x (6h+30m)
  alerts raised in 30 days: 2
  total outage, 10 min  at   1 min,  2.3% spent, on  29 min after
  5% errors, 2 hours    at  18 min,  2.1% spent, on  26 min after
  0.4% errors, 3 days   not detected

ticket: 1x (3d+6h)
  alerts raised in 30 days: 3
  total outage, 10 min  at   4 min,  9.3% spent, on 359 min after
  5% errors, 2 hours    at  73 min,  8.4% spent, on 353 min after
  0.4% errors, 3 days   at 940 min,  8.7% spent, on 281 min after

budget used by each, out of the whole 30 days
  total outage, 10 min   23.1%
  5% errors, 2 hours     13.9%
  0.4% errors, 3 days    40.0%
```

The naive rule raised 31 alerts: 3 real ones and 28 for blips that together use under 4% of the budget. The page rules raised 2, both real. They missed the slow leak, **as designed**: at burn rate 4 it needs no one woken. The ticket rule found it after about 16 hours, with 8.7% of the budget spent, so most of its eventual 40% could still be saved if someone acts.

Each row gives the minutes until the alert fired, the share of budget spent by then, and how long it stayed on after the problem ended. That last number shows the cost of long windows. The page stayed on 29 minutes after a 10-minute outage, because the 6-hour rule's short window is 30 minutes. A ticket stays open for hours. Without the short windows it would be far longer.

A monitoring system must also stop the three rules raising three notifications for one outage, for instance by letting a page suppress the ticket.

### Low traffic breaks the arithmetic

At 10 requests an hour, one failure is a 10% error share for that hour: burn rate 100, so a page, for one request. The workbook's [own options](https://sre.google/workbook/alerting-on-slos/) are to add synthetic traffic, to group small related services into one SLO, to make single failures matter less (client retries, fallbacks), or to lower the target or lengthen the window. Each hides something. Synthetic traffic that succeeds can mask real users failing.

## When the alert fires: incident management

An **incident** is an event that hurts, or threatens to hurt, users and needs an organised response. Without organisation, five engineers investigate the same graph, two change things at once, and the support team learns of the outage from customers.

### Declare early

Declaring costs little: a channel, a document, a named lead. Google's incident chapter says it is [better to declare an incident early and then find a simple fix](https://sre.google/sre-book/managing-incidents/) than to set up the structure hours into a growing problem. Its example triggers: a second team is needed, customers can see it, or an hour of focused work has not solved it.

A **severity level** says how bad it is, and therefore who is called. A small example scale:

| Level | Means | Response |
|---|---|---|
| SEV-1 | Core journey down, or data at risk | Page several teams, tell customers |
| SEV-2 | Major feature broken or badly slow | Page owner, incident commander |
| SEV-3 | Minor or has a workaround | Ticket, working hours |

PagerDuty's published guide adds a useful rule: if unsure between two levels, [treat it as the higher one](https://response.pagerduty.com/before/severity_levels/), and argue about it afterwards.

### Roles

The roles come from emergency services. One person may hold several in a small incident, but each has one owner.

| Role | Does | Does not |
|---|---|---|
| Incident commander | Keeps the picture, decides, delegates | Debug |
| Operations lead | Changes the system | Change it unannounced |
| Communications lead | Updates customers and staff | Guess at causes |
| Scribe | Keeps the timeline | Rely on memory |

The **incident commander** coordinates. They hold every role they have not handed out. In Google's description, [the operations team should be the only group modifying the system](https://sre.google/sre-book/managing-incidents/) during an incident, so that two fixes never collide.

### Mitigate first, explain later

**Mitigation** reduces the harm. Finding the **root cause** explains it. They are different jobs, and mitigation comes first. Google's summary is to [stop the bleeding, restore service, and preserve the evidence](https://sre.google/sre-book/managing-incidents/).

Prepared, reversible moves are what make this fast: roll back the last release, turn off a feature flag, move traffic to another region (see [disaster recovery](https://sanoy24.github.io/system-design-academy-site/disaster-recovery/index.md)), add capacity, shed load, or restart. The first question is "what changed?", and a recent release is the first suspect. Before a restart destroys the evidence, save what you can: logs, a memory or thread dump from one instance.

Mitigations can make things worse. A rollback fails if the new version has already changed the data format, and a failover can move the overload to the standby. Say what you are about to do, and what you expect to see, before doing it.

### Telling people

A **status page** is the public place that says what is broken. Good updates state what users see, since when, what is being done, and when the next update comes. Post on that schedule even when there is nothing new. Do not promise a repair time you cannot support.

The status page must not depend on the thing that is down. In the [2017 Amazon S3 outage](https://aws.amazon.com/message/41926/) in one region, AWS reported that for the first two hours it was "unable to update the individual services’ status on the AWS Service Health Dashboard" because the dashboard's administration console depended on S3. It used Twitter and a banner in the meantime.

Also keep one **incident document** that everyone can read: current impact, current actions, owners and a timeline. It saves the commander from repeating the story to every newcomer.

### Handover

Long incidents outlast people. A tired commander makes poor decisions. Hand over explicitly: brief the successor on the state, the open actions and the risks; have them say that they accept; announce it. Until then, the old commander is still in charge.

End the incident on purpose too: confirm from the SLI that users are served, note temporary measures that must be undone, and name the owner of the review.

## After: the postmortem

A **postmortem** is a written review of an incident: impact, timeline, causes, what went well, what did not, and follow-up actions. Agree in advance what triggers one. Google's [common triggers](https://sre.google/sre-book/postmortem-culture/) include user-visible downtime beyond a threshold, any data loss, on-call intervention such as a rollback, and a monitoring failure, meaning a human found the problem first.

A **blameless** postmortem assumes that people acted sensibly with what they knew, and asks why the system let a reasonable action cause harm. "Ana ran the wrong command" ends the inquiry. "The tool accepted a number that removed most of the servers, with no confirmation" starts it. Blame also has a practical cost: people stop reporting what they saw.

There is rarely one root cause. Ask what allowed the fault, what let it spread, why it was noticed late and why recovery was slow. Each question has its own fix.

An **action item** has one owner, a priority and a date, and can be checked. "Be more careful" is not one. "The deploy tool refuses to remove more than 5% of servers per step" is. Track them to completion, or the same incident returns.

### A warning about MTTR

It is tempting to report that mean time to recovery fell from 50 to 40 minutes. Incidents are few, and their durations vary enormously, so one long one moves the average more than any process change. A Google study using simulation concluded that such statistics are [poorly suited for decision making or trend analysis](https://sre.google/resources/practices-and-processes/incident-metrics-in-sre/) of production incidents. MTTR remains useful for reasoning about availability, as in [reliability basics](https://sanoy24.github.io/system-design-academy-site/reliability-basics/index.md). As a scoreboard, prefer the budget spent, and read the individual incidents.

## On-call health

**On-call** means being the person who responds to pages during a shift. It only works if the person can sleep, think and have a life.

The SRE book estimates that one incident, with its follow-up, takes about six hours, so [at most 2 incidents per 12-hour shift](https://sre.google/sre-book/being-on-call/) can be handled properly. For a rotation with a primary and a secondary on one site, it derives a minimum of eight engineers, from a rule that no one spends more than 25% of their time on call. Smaller teams do run rotations, but should know what they are asking of people.

Healthy practice: every page needs a human action; each has a **runbook**, a short page saying what it means and what to try; noisy alerts are fixed or deleted the same week; a night of pages is followed by rest; and someone reviews the pager load each month. A page that people acknowledge and ignore is worse than none, because it teaches them to ignore the next.

## Worked example: one incident, minute by minute

A shop sells at 200 requests a second, with a 99.9% SLO over 30 days, so its budget is 518,400 failed requests. All figures are invented.

| Time | Event |
|---|---|
| 14:02 | A release starts. 20% of checkout requests begin to fail. |
| 14:07 | Page: both the 1-hour and 5-minute windows are above 14.4. |
| 14:09 | Ana acknowledges and opens the dashboard. |
| 14:11 | Ana declares SEV-2 and takes command. |
| 14:13 | Ben joins as operations. Chi takes communications. |
| 14:16 | Ben: errors are all on the new version. Ana: roll back. |
| 14:18 | Status page: "Some payments are failing. We are reverting a change. Next update 14:30." |
| 14:27 | Rollback complete. Errors stop. |
| 14:30 | Status page: recovered, still watching. |
| 14:56 | The alert clears, because the 6-hour rule's 30-minute window is clean. |
| 15:00 | Incident closed. Postmortem owner: Ben. |

**Why 14:07?** The 1-hour error share passes 1.44% after 60 × 0.0144 / 0.20 = 4.3 minutes.

**What did it cost?** 25 minutes × 60 × 200 × 20% = **60,000** failures, which is **11.6%** of the month's budget.

**Where did the time go?** Detection 5 minutes, deciding what to do 9, the rollback itself 11. The biggest saving is in the rollback. A release sent first to 1% of users would have shrunk the damage to about 1/100 for the same minutes, provided something compares the new version with the old, since a 0.2% overall error share would not trip the page. That is [shipping safely](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md).

**What follows?** By the example policy, 11.6% is under the 20% that forces a postmortem, but a rollback was needed, so the team writes one. Its actions: canary releases for checkout (owner, date); a test for the failing payment path; and a rollback that switches traffic in 1 minute. Friday's release goes ahead if the remaining budget for the window allows it, which is now a question with an answer.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| Stricter SLO | Fewer failures for users | Cost, slower change |
| Request-based SLI | Weighs real impact | Quiet-hour outages look small |
| Window-based SLI | Simple to explain | Hides low steady failure |
| Longer window | Stable, fair | Old incidents linger |
| Faster alerting | Less budget lost | More false pages |
| Formal incident roles | Order, clear updates | Overhead on small faults |

A side project or an internal tool used by ten people in office hours needs a health check and an email, not burn-rate alerts and a commander. Adopt the parts in this order: one SLI, one SLO, a budget policy, then alerts.

## In real systems

**Google** publishes the method used in this chapter: the [alerting chapter](https://sre.google/workbook/alerting-on-slos/) walks through six designs, from a plain threshold to multiwindow multi-burn-rate, and rates each on precision, recall, detection time and reset time.

**Amazon S3** shows that an SLA has its own arithmetic: [averaged 5-minute error rates](https://aws.amazon.com/s3/sla/), and credits that the customer must request. Its [2017 outage summary](https://aws.amazon.com/message/41926/) also shows a public review that names a mistyped command and then describes the tool that allowed it: it has since been changed to remove capacity more slowly and to refuse to go below a minimum.

**PagerDuty** publishes its [incident roles](https://response.pagerduty.com/before/different_roles/): an incident commander who does not repair things, a scribe, subject experts, and liaisons for customers and for internal staff.

## Common mistakes

**Aiming for 100%.** There is no budget, so every change is a breach.

**An SLI measured only on the server.** The worst outages, where nothing arrives, look perfect.

**Averages in an SLI.** A mean latency of 200 ms can hide one user in twenty waiting seconds.

**"99.9% means 43 minutes" for a request-based SLO.** It depends on how much traffic each minute carried.

**Factors copied without their window.** 14.4 means 2% in an hour only for 30 days.

**Debugging while users suffer.** Restore service first, and save only the evidence that the repair would destroy.

**Everyone helping.** Without a commander, two people make conflicting changes.

**Action items without owners.** The review is written and the incident repeats.

## Exercises

### 1. Budget arithmetic

An API serves 50 requests a second on average, with a 99.5% SLO over 28 days. What is the budget in requests, and in full-outage minutes? An incident fails 30% of requests for 40 minutes. What share of the budget did it use?

<details><summary>Solution</summary>

Requests: 50 × 86,400 × 28 = 120,960,000. Budget: 0.5% = **604,800** failures. Time: 0.5% of 28 days is 40,320 × 0.005 = **201.6 minutes**.

Incident: 50 × 60 × 40 × 0.3 = 36,000 failures, which is 36,000 / 604,800 = **6.0%** of the budget, assuming average traffic.

</details>

### 2. Which alert fires?

For a 99.9% SLO over 30 days, a bug makes 0.8% of requests fail, starting now. Which of the three rules fires, and roughly when?

<details><summary>Solution</summary>

0.8% is burn rate 8. It is below 14.4, so the 1-hour rule never fires. It is above 6: the 6-hour window crosses 0.6% after 360 × 0.006 / 0.008 = **270 minutes**, and the 30-minute window was over long before. So a page arrives at about four and a half hours, when 8 × 4.5 / 720 = 5% of the budget is gone. The ticket rule comes later, because its 3-day window needs 72 hours × 0.001 / 0.008 = 9 hours.

</details>

### 3. Change the simulation

In `burnrate.py`, remove the short windows from the two page rules. Predict what changes, then run it.

<details><summary>Solution</summary>

The rules become `over(t, 60, 14.4) or over(t, 360, 6)`. Detection times stay the same or become earlier. Alerts stay on far longer: the total outage keeps the 6-hour condition true until the outage leaves the window, about 6 hours later. The long window alone says "a lot was spent recently", not "it is still happening".

</details>

### 4. Rewrite the review

"Root cause: the engineer forgot to run the migration. Action: engineers must remember to run migrations." Rewrite both.

<details><summary>Solution</summary>

Causes: the release needed a manual step that nothing checked; the new code started even though the schema it needed was missing; the first signal was a customer report, so detection was late. Actions, each with an owner and date: run migrations as a step of the release pipeline; the service reports "not ready" if the schema version is wrong; alert on the checkout SLI's burn rate.

</details>

### 5. Design it

A nightly job must deliver invoices by 06:00. Define an SLI, an SLO and an alert.

<details><summary>Solution</summary>

SLI: the share of invoices delivered by 06:00 on the day they are due (a freshness indicator). SLO: 99.5% over 28 days, to be agreed with the business. Burn-rate rules on request windows fit poorly, because all events happen in one burst. Alert on progress: at 03:00, page if the remaining work at the current speed will not finish by 05:00, and ticket any invoice still failing at 06:00. Alert also if the job did not start at all, since no events means no errors.

</details>

## Check your understanding

```quiz
? All servers are down for ten minutes. The server-side success ratio shows no dip. Why?
% Debugging
- The budget absorbed the failures :: A budget does not change what is measured.
+ Dead servers count nothing :: Yes. Requests that never arrive are invisible there. Measure further out.
- Ratios cannot fall below the SLO :: A ratio can take any value from 0 to 1.
- The window is too long to show ten minutes :: A long window shrinks a dip but does not remove it.
! Who does the counting?
@ indicators

? A service has 99.9% as its SLO over 30 days. 1% of requests are failing. How fast is the budget burning?
+ Burn rate 10 :: Yes. 1% divided by the allowed 0.1%.
- Burn rate 1 :: That is a failure share of 0.1%.
- Burn rate 0.1 :: The division is the other way round.
- Burn rate 100 :: That would be a 10% failure share.
@ burn rate

? Why does a burn-rate page require a short window as well as a long one?
- To detect problems much sooner than one window can :: The long window decides when it first fires.
+ So it stops soon after the harm stops :: Yes. The short window shows the problem is still going on.
- To reduce the storage that the query needs :: It adds a query.
- So that it can fire on a single failed request :: The long window prevents that.
@ burn rate

? Checkout needs three services that each succeed 99.9% of the time, independently. What follows?
% Scenario
- Checkout can offer 99.9%, the lowest of them :: Failures of different dependencies add up.
+ Checkout reaches at most about 99.7% :: Yes. Unless a dependency is made soft or its failures are hidden by retries or queues.
- Checkout can offer 99.999%, since failures rarely coincide :: That is the arithmetic for redundant copies, not for required parts.
- Nothing, because SLOs of dependencies do not matter :: A failed hard dependency is a failed request.
@ dependencies

? A provider's SLA says 99.9% with a 10% credit. What does it tell you?
- The service will be up 99.9% of the time :: It is a refund rule, not a forecast.
- Your losses from an outage are covered :: The credit is a share of their charges, not of your loss.
+ What you are owed when it falls short :: Yes. Measure the real behaviour yourself.
- The provider's internal target is 99.9% :: Internal targets are usually stricter and not published.
@ agreements

? Ten minutes into an outage, an engineer says a restart would help but would lose the evidence of the cause. What is a good decision?
% Scenario
- Wait until the root cause is understood :: Users keep failing while you investigate.
+ Capture evidence from one instance, then restart :: Yes. Mitigate soon and keep what the review needs.
- Restart everything at once without telling anyone :: Others are investigating, and it may be needed again.
- Close the incident and open a ticket :: Users are still affected.
@ incidents

? Who should change the production system during a large incident?
- Anyone with an idea, to save time :: Changes collide and nobody knows which one worked.
- The incident commander, as the most senior :: The commander coordinates and need not be senior.
+ The operations lead and their team :: Yes, announcing each change.
- The communications lead :: Their job is updates.
@ roles

? MTTR fell from 90 to 45 minutes this quarter, with four incidents each. What can you conclude?
- The new runbooks halved recovery time :: Four incidents with widely varying lengths cannot show that.
+ Very little without reading the incidents :: Yes. One long incident can swing the average.
- The service became twice as available :: Availability also depends on how often it fails.
- Detection improved, but repair did not :: MTTR alone does not separate them.
@ MTTR

? A service gets 20 requests an hour and has a 99.9% SLO. Its burn-rate page fires often for single failures. Suggest two changes.
% Design challenge
= Add synthetic requests so that one failure is a smaller share, or combine it with related services into one SLO. Make a single failure matter less, with client retries or a queued fallback. Or agree a lower target or a longer window that matches what users actually need. State what each hides: synthetic successes can mask real users failing, and grouping can hide one small service being fully down.
@ low traffic
```

## Summary

- An **SLI** is good events over valid events, measured close to the user. **Request-based** and **window-based** figures of the same day can differ greatly.
- An **SLO** adds a target and a window. 100% is the wrong target. An **SLA** adds consequences and should be looser.
- The **error budget** is 100% minus the SLO. A written policy says what happens when it is spent.
- **Burn rate** is the pace of spending. Page on fast burn, ticket on slow burn, and use two windows.
- In an **incident**, declare early, give one person command, mitigate before explaining, and tell users on a schedule.
- A **blameless postmortem** looks at what the system allowed, and produces owned, dated actions.

Most incidents start with a change. So the next question is how to make changes that hurt few users and can be undone quickly: [shipping safely](https://sanoy24.github.io/system-design-academy-site/safe-delivery/index.md).

## Mastery checklist

```checklist
I can write an SLI as good over valid events and say where I would measure it
I can turn an SLO into a budget in requests and in minutes, and say when minutes mislead
I can explain the difference between an SLO and an SLA using a real set of terms
I can derive the burn rates 14.4, 6 and 1 and say which pages and which opens a ticket
I can tell whether a target is possible given its hard dependencies
I can name the incident roles and say what each does not do
I can choose a mitigation and state what could make it worse
I can turn "human error" into causes and actions that can be checked
```
