# Lab: Build a Notification Service

> Accept each request once, keep login codes ahead of campaigns, retry without going past the end time, contain a slow provider, and survive crashes and lost answers, with fake push, email and SMS companies.

Source: https://sanoy24.github.io/system-design-academy-site/lab/notification-service/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-27.

## Objective

Build a service that tells users things by push message, email and SMS, through outside companies that are slow, fail, and sometimes do the work without saying so. A login code must arrive in time even during a campaign, and nobody should get a message twice without need. You write it in six steps, and tests tell you when each step is right.

This lab goes with the chapter [Design: Notification Service](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md).

## Prerequisites

- [HTTP](https://sanoy24.github.io/system-design-academy-site/http/index.md): methods, status codes and header fields.
- [Transactions](https://sanoy24.github.io/system-design-academy-site/transactions/index.md): commit and rollback.
- [Connections and timeouts](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md): why a timeout does not tell you what happened.
- [Delivery and idempotency](https://sanoy24.github.io/system-design-academy-site/delivery-idempotency/index.md): why something is sent twice, and how the receiver notices.
- [Containing failure](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md): circuit breakers and bulkheads.
- You should be able to read Python with classes and threads. The [job worker lab](https://sanoy24.github.io/system-design-academy-site/lab/job-worker/index.md) is a good warm-up for leases and retries.

## The problem

Other teams in a company ask your service to tell a user something. There are three **kinds** of message:

| Kind | Channels | Lane | Useless after | Can be turned off |
|---|---|---|---|---|
| `login_code` | SMS | `urgent` | 60 seconds | No |
| `order_shipped` | push, email | `normal` | 24 hours | Yes |
| `offer` (a campaign) | push, email, SMS | `bulk` | 24 hours | Yes |

A **notification** is what a team asks for. A **delivery** is one notification on one channel. A **provider** is the outside company that does the last step. A **lane** is a level of urgency. The **end time** is the moment after which a delivery is no longer worth sending. The channels and the 24 hours are choices made for this lab.

You are given a service that runs but does this badly. A retried request makes a second notification. A campaign delays login codes. A slow email company delays everything. A lost answer makes it send again and again, and a crash leaves deliveries stuck for ever.

The finished service answers these requests:

| Request | Answer |
|---|---|
| `POST /v1/notifications`, header `Idempotency-Key`, body `{"user_id", "kind", "data"}` | 202 with `{"id", "status": "accepted"}`. The same key and body again: the same id. The same key with another body: 422. No key or an unknown kind: 400 |
| `GET /v1/notifications/ID` | The state of each delivery, or 404 |
| `PUT /v1/users/ID/preferences`, body such as `{"offer": {"email": false}}` | 204. Turning off `login_code`: 422 |
| `POST /v1/callbacks/PROVIDER` | 204, also for a repeat. A wrong signature: 401 |

A delivery is in one of these states:

| State | Meaning |
|---|---|
| `pending` | Waiting, for its first try or a retry |
| `sending` | A worker holds it |
| `sent` | The provider accepted it |
| `delivered` | The provider told us later that it arrived |
| `failed` | The provider refused it for good |
| `expired` | Its end time came first |
| `suppressed` | The user turned it off, or the address no longer exists |
| `unknown` | We asked, got no answer, and will not ask again |

## What you need

Python 3.12 or newer and nothing else. No packages, no Docker, no network. The database is SQLite, which comes with Python. Everything runs on your own computer, on `127.0.0.1`, on the ports 47250 (your service) and 47260 (the fake providers). You need three terminal windows.

On macOS and Linux, type `python3` if `python` is not found.

## The files

Press **Download the lab** at the top of the page and unpack the ZIP file. Open your terminals in the `notification-service` folder it contains.

| File | What it is |
|---|---|
| [service.py](https://sanoy24.github.io/system-design-academy-site/labs/notification-service/service.py) | Your starting point, with `TODO` comments. The only file you change |
| [base.py](https://sanoy24.github.io/system-design-academy-site/labs/notification-service/base.py) | Ready made: the kinds, the tables, the HTTP API, the calls to providers and the worker threads. Read it first |
| [providers.py](https://sanoy24.github.io/system-design-academy-site/labs/notification-service/providers.py) | Three fake companies in one program. It prints what each user really received |
| [client.py](https://sanoy24.github.io/system-design-academy-site/labs/notification-service/client.py) | Sends requests, so that you need no `curl` |
| [test_service.py](https://sanoy24.github.io/system-design-academy-site/labs/notification-service/test_service.py) | The tests, one group for each step |
| [solution/service.py](https://sanoy24.github.io/system-design-academy-site/labs/notification-service/solution/service.py) | One possible answer. Open it after you have tried |

## Start the initial version

In the first terminal, start the providers, and in the second your service:

```bash
python providers.py
```

```bash
python service.py
```

In the third, ask for the same login code three times with one key, the third time with another code:

```bash
python client.py send login_code ann --key k1
python client.py send login_code ann --key k1
python client.py send login_code ann --key k1 --code 999999
python client.py inbox
```

You get three different ids, and Ann gets three messages. The `inbox` command shows what reached the users. Now make the SMS company lose its answers: it sends the message, then closes the connection without a word.

```bash
python client.py provider sms lose=1000000
python client.py send login_code bob
python client.py inbox
python client.py provider sms lose=0
```

Within a second or two Bob has received dozens of codes, marked `[AGAIN]`. The last command stops it.

Stop the programs with Ctrl+C. To start again from nothing, delete the files whose names begin with `notifications.db`, and run `python client.py inbox --clear` while the providers run.

## How the code is arranged

`Service.accept` stores one row for the notification and one for each delivery. The `Runner` in `base.py` starts the worker threads that `Service.plan` asks for. Each thread calls `work_once` for one provider, which claims a delivery (`claim`), sends it (`self.gateway.send`) and stores what happened (`record`).

The database is the queue. There is no other: a delivery that is `pending` and due is a job. So accepting a request and queueing its work are one commit, and there is no second system to disagree with.

`self.store.writing()` starts a transaction with [`BEGIN IMMEDIATE`](https://www.sqlite.org/lang_transaction.html), which takes SQLite's one write lock at once. No other writer can come between what you read and what you write inside the block. Leaving the block with an error undoes all of it. Keep these blocks short, and never call a provider inside one.

## Guided steps

Run all the tests with `python test_service.py`. On the untouched starter, 46 of the 52 fail. The other 6 check things that are already right and must stay right. Run one group at a time while you work. To see the same tests pass against the answer, add `--solution`. The tests move a clock by hand, so no test waits for a lease or a retry. A few start real worker threads and wait at most 4 seconds.

### Step 1: accept once

A team sends a request, and the connection drops before the answer arrives. It cannot know whether you got it. So it sends the same request again, with the same **idempotency key** (a name the caller makes up for one request).

Write `accept`. In **one** transaction:

- Look for the key. Found with the same body: return the first id. Found with another body: raise `Refused`, which becomes 422.
- Otherwise insert the notification, its deliveries and the key.

Return, and so answer **202**, only after the commit. 202 means "accepted, not yet done". If the process dies before the commit, nothing exists and the retry starts clean. If it dies after, the retry finds the key. The header and the 422 follow the [IETF draft for `Idempotency-Key`](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/), which is a draft, not yet a standard.

```bash
python test_service.py Step1AcceptOnce
```

**Expected behaviour:** restart the service and repeat the three `send` commands with `--key k2`. The second shows the same id as the first. The third is 422.

### Step 2: check again just before sending

A campaign can wait in the queue for hours. In that time the user may turn offers off, and a login code may die. So the check that counts is the one made just before the call.

- In `set_preferences`, refuse to turn off a required kind, and store nothing of that request.
- In `turned_off`, read the preferences.
- In `claim`, end the delivery as `expired` or `suppressed` without sending it.
- In `accept`, start a delivery that is already turned off as `suppressed`. This saves work. It does not replace the check in `claim`.

```bash
python test_service.py Step2BeforeSending
```

**Expected behaviour:**

```bash
python client.py prefs ann login_code sms off
python client.py prefs ann offer email off
python client.py send offer ann
python client.py status ID
```

The first is 422 and the second 204. In the status, put your id in place of `ID`: email is `suppressed`.

### Step 3: lanes

With one queue in order of arrival, a login code waits behind every offer that came before it. Order alone is not enough either: if every worker is busy with offers, the most urgent delivery still waits for one to finish.

- In `next_due`, take only the lanes given, the most urgent first.
- In `plan`, keep at least one thread for `URGENT` only. A reserved worker is often idle. That is its price.

```bash
python test_service.py Step3Lanes
```

**Expected behaviour:** restart the service. Make SMS slow and start a campaign, then ask for a login code:

```bash
python client.py provider sms slow=0.5
python client.py campaign 200
python client.py send login_code cy
python client.py status ID
python client.py counts
```

The login code is `sent` within a second or two, while many offers to SMS are still `pending`. Set `slow=0` afterwards.

### Step 4: retries that stop

Write `retry_delay`, and the rest of `record` except the missing answer, which is step 6.

- 429 (too many requests) and 5xx mean "later". Wait longer after each attempt (**exponential backoff**), with a random part (**jitter**), so that thousands of failed deliveries do not return at the same instant. **Full jitter** means: a random time between zero and the limit for this attempt.
- If the provider sends [`Retry-After`](https://www.rfc-editor.org/rfc/rfc9110.html#section-10.2.3), wait at least that long.
- Never plan a retry at or after the end time. Write `expired` now.
- Any other 4xx means that the same request will fail again: `failed`.
- [410 Gone](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.5.11) means that the address no longer exists. Store it in `dead_addresses`, in the same transaction, and let `turned_off` say yes for it, so that nothing is sent to it again.

The fake providers use 410. Real ones differ: Firebase Cloud Messaging, for example, answers [404 with `UNREGISTERED`](https://firebase.google.com/docs/cloud-messaging/error-codes) for a token that is gone. Read your provider's list of errors. A rule such as "every 4xx is permanent" would also fail every delivery while your own password for the provider is wrong.

```bash
python test_service.py Step4Retries
```

**Expected behaviour:** run `python client.py provider sms fail=on` and send a login code. The service prints `answer 503, now pending` again and again, with waits that tend to grow, and within a minute `now expired`. Set `fail=off`. Then run `provider email dead=bob@example.com` and send `order_shipped` to `bob` twice: the first email is `failed`, the second `suppressed`.

### Step 5: a pool and a breaker for each provider

A slow email company holds every thread that calls it. With one shared set of threads, SMS soon has none left.

- In `plan`, give each provider its own `WORKERS` threads, one of them kept for urgent. This is a **bulkhead**: trouble in one part cannot use up the others.
- Write `Breaker`. After `BREAKER_FAILURES` failures in a row it is **open**: no calls for `BREAKER_OPEN` seconds. Then it is **half open**: one trial call. Success closes it, failure opens it again.
- In `work_once`, ask the breaker before you claim. A claimed delivery that you do not send has used an attempt for nothing.

Three traps have their own tests. A call that started before the breaker opened may succeed late: it must not close it. A trial with nothing to send, or one that ends in an exception, must not stay "out" for ever. A 429 is an answer from a working provider, not a failure.

```bash
python test_service.py Step5Providers
```

**Expected behaviour:** restart, run `python client.py provider email slow=5`, then `python client.py campaign 30`. `python client.py counts` shows push and SMS `sent` while email stays `pending`.

### Step 6: no answer, crashes and callbacks

This is the hard step. After a timeout the message may be on its way, or it may not.

- **Provider takes keys:** send again with the same key, the delivery id. The provider sends nothing new for a key it knows.
- **No keys:** the kind decides. A `login_code` is sent again, because a second code is harmless and no code locks the user out. An `offer` becomes `unknown`, because a second advert is worse than none. `order_shipped` is sent again too, a choice of this lab.

Once one attempt had no answer, never write `failed`, `expired` or `suppressed` later: they would claim that nothing was sent. Write `unknown`. The column `maybe_sent` remembers that an answer was missing.

A worker can die at any point, so `claim` gives it a **lease**: 30 seconds to report back. A row that is still `sending` after that is taken over by another worker, which must treat it like a missing answer. The first worker may not be dead, only slow. So each claim raises `token` by one, and `record` writes only if the row still has the worker's token. This is the idea of the [fencing token](https://sanoy24.github.io/system-design-academy-site/coordination-locks/index.md).

Finally, `callback`. The provider reports later what became of a message. Check the [HMAC](https://docs.python.org/3/library/hmac.html) signature of the raw bytes with `compare_digest`, which is made to resist timing attacks. Callbacks repeat, arrive in the wrong order, and can arrive **before** your worker has stored `sent`. `CALLBACK_FROM` lists the states from which each news may move a delivery. Then `record` must leave a row alone that is no longer `sending`.

```bash
python test_service.py Step6UnknownAndCrashes
```

**Expected behaviour:** run `python client.py provider push lose=1` and send an offer. Its push is `unknown`, and `inbox` shows that the user got it. `python client.py forge ID` sends a callback with a false signature and gets 401.

## Test cases

| Group | It checks |
|---|---|
| Step1AcceptOnce | One notification for one key, 422, a failure between each two inserts, a restart, ten requests at once, the API |
| Step2BeforeSending | Preferences before and after arrival, the required kind, the 60 second limit to the second |
| Step3Lanes | Urgent before normal before bulk, also when every bulk worker is busy |
| Step4Retries | Each wait, the cap, `Retry-After`, the end time, permanent failures, dead addresses, one write for result and address |
| Step5Providers | Open, half open and closed, late answers, a hanging email company |
| Step6UnknownAndCrashes | A crash before and after the send for each rule, takeover, the old worker, callbacks early, repeated, reordered and forged |

The tests replace the providers with objects in the test file, and use databases in temporary folders. They call `accept`, `claim`, `record`, `work_once`, `callback`, `plan`, `status`, `set_preferences` and `Breaker`, so keep those names.

## Failure scenarios to try

Use the finished service: run `python solution/service.py`, or your own. Say what you expect first. Before each scenario, stop everything, delete the database files, start again and clear the inbox.

### 1. The email company is slow

```bash
python client.py provider email slow=5
python client.py campaign 20
python client.py counts
```

The service waits 2 seconds for an answer. Push and SMS finish. Email stays `pending`, the log shows `answer None, now pending`, and after five of those the breaker opens: from then on only about one email call every 12 seconds. Yet `inbox` shows emails arriving. The slow company does the work after you stopped listening. Because it takes keys, asking again sends nothing new. Now run `python client.py provider email slow=0` and wait. All emails end as `sent`, and nobody has one twice. It takes about a minute if you were quick. The longer the trouble lasted, the longer the waits, up to 5 minutes.

### 2. Answers are lost

```bash
python client.py provider sms lose=1
python client.py send login_code ann
python client.py provider push lose=1
python client.py send offer bob
python client.py provider email lose=1
python client.py send order_shipped cy
```

Wait a few seconds after each pair. Ann gets her code twice (`[AGAIN]`), and it is `sent` with 2 attempts. Bob's push is `unknown`, though he has it. Cy's email is `sent` with 2 attempts, and the providers' terminal says `seen before, nothing sent`.

Now trust a promise that is not kept: `python client.py provider email keys=off lose=1`, then send `order_shipped` to `dee`. The service still believes email takes keys, and Dee gets two emails. Check such a promise before you rely on it, and for how long the provider remembers a key.

### 3. Kill a worker in the middle of a send

Run the API and the workers as two processes, so that you can kill one:

```bash
python solution/service.py --no-workers
```

```bash
python solution/service.py --no-api --timeout 20
```

In the third terminal, run `python client.py provider sms slow=10`, send a login code, and within 8 seconds kill the worker with the pid it printed: `kill -9 PID` on macOS, Linux and Git Bash, `Stop-Process -Id PID -Force` in PowerShell. The status says `sending`, with nobody working on it. Start the worker again at once. About 30 seconds after the first claim, it takes the delivery over and sends it again. The status ends as `sent` with 2 attempts, and Ann has two codes: the provider finished the first send although the caller was dead.

Now run `provider sms slow=0` and `provider push slow=10`, and do the same with an `offer`. This time the new worker does not send. The push ends as `unknown`.

### 4. A worker that is alive but too slow

Keep `--no-workers` for the API, and start **two** workers, each with `--no-api --timeout 60`. Run `python client.py provider sms slow=40` and send a login code. Each call now takes longer than the lease.

After 30 seconds the delivery is claimed again while the first call is still open. At about 40 seconds the first worker gets its 200 and prints `result dropped`. At about 60 seconds the second lease has run out too, the code is past its end time, and the delivery is closed as `unknown`. At about 70 seconds the second answer is dropped as well. Ann got two codes, the second one `LATE`, and the database says `unknown`.

Nothing is wrong with the owner check here. The mistake is the settings: a call may never be allowed to take longer than the lease. That is why the normal timeout is 2 seconds.

### 5. The SMS company is down

```bash
python client.py provider sms fail=on
python client.py send login_code ann
```

Send several. The breaker opens after five failed calls, and then one trial goes out every 10 seconds. Nothing reaches anyone, and within about a minute and a half every code is `expired`. A delivery can be marked a few seconds late, because a worker notices it only when the breaker lets one through. It is never sent late.

### 6. Callbacks in every order

```bash
python client.py provider email callbacks=early
python client.py provider push callbacks=reversed
python client.py provider sms callbacks=twice
python client.py send offer ann
```

All three end as `delivered`. Read the service's log: the email callbacks arrived before the worker had its answer, so its result was dropped.

## Independent challenges

No steps and no solution. Write a test for each before you write the code.

1. **Campaigns.** Add `POST /v1/campaigns` (202) and `POST /v1/campaigns/ID/stop` (202). Creating 5 million deliveries takes a while. How do you make them in pieces, survive a crash in the middle, and stop?
2. **A provider's rate limit.** `provider push rate=5` answers 429 above 5 messages a second. Make your workers stay under the limit, instead of learning it from errors. How do two worker processes share it?
3. **Renew the lease.** A long send renews its lease while it runs. What happens when the renewal fails?
4. **A second provider for SMS.** When the breaker of the first is open, use the second, for login codes only. What can the user receive now?
5. **Clean up.** `request_keys` grows for ever. When is it safe to delete a row? What does a late retry get then?
6. **Who may ask?** Anyone can call this API and read any status. Give each team a secret, and scope idempotency keys to the team.

## What you learned

- Accepting and remembering the key must be one commit. 202 comes after it.
- Rules such as preferences and end times are checked when you act, not only when you are asked.
- Priority in the queue is not enough. Urgent work also needs workers that bulk work cannot take.
- A retry needs a wait, a random part and an end.
- Separate pools and breakers keep one company's trouble to its own channel.
- Exactly once cannot be promised here. With a provider's key you can ask again safely. Without it you choose, for each kind, between perhaps twice and perhaps never.
- A lease lets others finish your work, so the old owner must be refused when it returns.

This service is a teaching tool. It uses Python's `http.server`, which [is not recommended for production](https://docs.python.org/3/library/http.server.html). It has no TLS and no accounts, it makes up addresses from user ids, and SQLite puts everything on one machine with one writer. Each process has its own pools and breakers. A user who turns a message off in the last moment before the call still gets it.
