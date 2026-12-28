# Metrics, Logs and Traces

> Counters, gauges and histograms in Prometheus, structured logs without personal data, trace propagation, and head against tail sampling.

Source: https://sanoy24.github.io/system-design-academy-site/observability/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Metrics tell you that something is wrong, traces where, and logs what happened there.

A shop has five services behind one checkout button. At 14:10 customers start to complain that checkout is slow. The on-call engineer opens the dashboard of each server. Processor use is 20%. Memory is fine. Every service says it is up. Each team reports, truthfully, that its own part looks healthy.

Somewhere inside one request, three seconds are being lost. Nothing on those dashboards can say where, because they describe machines, and the question is about one request that crossed five programs.

This chapter is about collecting the evidence that answers such questions, before you need it.

## What you will learn

By the end of this chapter you should be able to:

- Choose between a counter, a gauge and a histogram, and estimate what a set of labels will cost.
- Write the basic Prometheus queries for request rate, error share and latency percentiles, and avoid three classic mistakes in them.
- Write logs that a machine can search, without leaking personal data.
- Explain how a trace ID travels between services in the `traceparent` header.
- Compare head sampling with tail sampling, and say what each one loses.
- Describe what the OpenTelemetry API, SDK, Collector and protocol each do.
- Decide what goes at the top of a dashboard, and what should wake a person.

You need [how services talk](https://sanoy24.github.io/system-design-academy-site/service-communication/index.md) and [latency and throughput](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md). This chapter uses percentiles, [tail latency](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md#tail-latency) and saturation from the second one.

## A patient in a hospital

A monitor by the bed records heart rate all day. It is cheap, always on, and shows at once that something changed and when, but not why. The nurses write notes, "14:05, chest pain after lunch", each detailed and costly, which you read once you know the patient and the hour. And the patient's file records the journey through admission, X-ray and laboratory, showing where the time went across departments. It works only because every department writes the **same patient number** on its form.

These are metrics, logs and traces. The comparison is weak in one way. A hospital keeps a file for every patient. A busy system often cannot afford to keep the journey of every request, so it must choose which to keep, sometimes before knowing which will matter.

## Three kinds of evidence

**Monitoring** means collecting chosen numbers about a system and alerting when they look wrong. **Observability** is the ability to tell from outside what a system is doing, including in situations nobody planned a dashboard for. **Telemetry** is the data a running program emits for this purpose. **Instrumenting** a program means adding the code that emits it.

The three common kinds of telemetry are called **signals**.

| Signal | What one item is | Question it answers | Cost grows with |
|---|---|---|---|
| Metric | A number at a time | Is something wrong? Since when? | Number of series |
| Log | A record of one event | What exactly happened here? | Events written |
| Trace | The path of one request | Where did the time go? | Requests kept |

The last column is the reason all three exist. A metric that counts requests costs about the same at 10 requests per second as at 10,000, because it only increases a number. A log line per request costs a thousand times more at the higher rate.

## Metrics

A **metric** is a named measurement. Recorded again and again, it forms a **time series**: a list of (time, value) pairs. Metrics are the most common case of the [time series data](https://sanoy24.github.io/system-design-academy-site/specialized-databases/index.md) that special databases store. That chapter explains downsampling and the compression that makes each point small.

The examples here use [Prometheus](https://prometheus.io/docs/concepts/data_model/), a widely used open source metrics system, in which "every time series is uniquely identified by its metric name and optional key-value pairs called labels".

### Counter, gauge, histogram

A **counter** only goes up, and returns to zero when the process restarts. Use it for things that happen: requests served, errors, bytes sent. Its raw value ("8,412,977 requests") means little. Its speed of growth means a lot.

A **gauge** goes up and down. Use it for a current level: requests in flight, queue length, memory used, open connections. A gauge read every 15 seconds misses anything that rose and fell between two readings.

A **histogram** records a distribution. It has a set of **buckets**, each with an upper limit, and counts the observations in each. In a **classic** Prometheus histogram the counts are cumulative: the bucket `le="0.5"` counts every request that took at most 0.5 seconds. The histogram also keeps the total count and the sum of all observed values.

```text
http_request_duration_seconds_bucket{le="0.1"}   7200
http_request_duration_seconds_bucket{le="0.5"}   9400
http_request_duration_seconds_bucket{le="1"}     9700
http_request_duration_seconds_bucket{le="+Inf"} 10000
http_request_duration_seconds_count             10000
http_request_duration_seconds_sum                2210.5
```

Read it downwards. 7,200 requests took at most 0.1 s. Another 2,200 took between 0.1 and 0.5 s. 300 took longer than 1 s.

A **summary** type computes percentiles inside the program, but the [results cannot be combined across processes](https://prometheus.io/docs/practices/histograms/).

Prometheus also has **native histograms**, which choose bucket limits automatically, give finer resolution and store one histogram as one series. They [became a stable feature in version 3.8](https://prometheus.io/docs/specs/native_histograms/), but a server still has to be told to scrape them (`scrape_native_histograms`), and your client library has to produce them. This chapter uses classic histograms, which you will meet everywhere.

### Labels and cardinality

A **label** is a key and value attached to a measurement, such as `route="/checkout"` or `status="500"`. Labels let you slice: errors by route, latency by version.

The price is that [every unique combination of label values is a new time series](https://prometheus.io/docs/practices/naming/). The number of series is the metric's **cardinality**, and it is a product, not a sum. Take a request counter with example numbers:

```text
services 8 x instances 10 x routes 20 x methods 3 x statuses 5
= 24,000 series
```

That is manageable. Now turn it into a histogram with 12 buckets, plus `_sum` and `_count`. Each combination needs 14 series, so **336,000**. Scraped every 15 seconds, one series gets 5,760 samples a day. Prometheus [stores an average of only 1-2 bytes per sample](https://prometheus.io/docs/prometheus/latest/storage/), so 336,000 series need roughly 2 to 4 GB of disk per day. Disk is only part of the cost: active series and their index are also held in memory, and every query over them has to read them all.

Now someone adds a `user_id` label "to debug one customer". With 100,000 users, the 24,000 combinations of the plain counter can become up to 2.4 billion. The real number is lower, because not every user calls every route, but it can easily be millions, and it keeps growing. The monitoring system runs out of memory, usually in the middle of an incident, when traffic is unusual.

The official advice is strict: [try to keep the cardinality of your metrics below 10](https://prometheus.io/docs/practices/instrumentation/) as a general guideline, and look for another way once it passes 100. The rule of thumb:

- **Good labels** have a small, fixed set of values: route template, status class, region, version.
- **Bad labels** grow with users or traffic: user ID, order ID, email, raw URL, error message.

`/orders/{id}` is a route template; `/orders/48213` creates a series per order. Detail about one user or one order belongs in logs and traces, which store events and not series.

## Getting metrics out: pull and push

In the **pull** model the monitoring server fetches. Each program offers its current values as plain text, usually at `/metrics`, and Prometheus **scrapes** that page on a schedule. In the **push** model the program sends its values to a collector.

| | Pull (scrape) | Push |
|---|---|---|
| Who needs to know whom | Server finds the targets | Program knows the address |
| A silent target | Visible: the scrape fails | Looks like "no data" |
| Short jobs | May end before a scrape | Fits well |
| Behind a firewall or NAT | Server must reach in | Program connects out |

Prometheus prefers pulling, partly because [you can more easily and reliably tell if a target is down](https://prometheus.io/docs/introduction/faq/): a failed scrape is itself a signal. For jobs too short to be scraped there is a Pushgateway, but the documentation says that [usually the only valid use](https://prometheus.io/docs/practices/pushing/) is the outcome of a batch job that belongs to no particular machine. It keeps the last pushed value for ever, so a dead job can look fine. OpenTelemetry, described below, mainly pushes. Neither model is wrong. Choose by which row of the table hurts you.

Either way, values are read at intervals. A counter still includes everything that happened between two readings. A gauge does not.

## Asking questions with PromQL

**PromQL** is the query language of Prometheus. Three ideas cover most daily use.

### Rate of a counter

`http_requests_total[5m]` means "the samples of the last five minutes". `rate()` turns them into growth per second:

```text
rate(http_requests_total[5m])
```

A restarted process starts counting from zero. `rate()` [adjusts for such breaks](https://prometheus.io/docs/prometheus/latest/querying/functions/): when a value is lower than the one before, it assumes the counter was reset and counts the new value as growth. What the old process counted after its last scrape is lost. `rate()` needs at least two samples in the range, so the range must cover several scrape intervals.

`increase()` gives the growth over the range in place of per second. It extrapolates to the edges of the range, so it may return a non-integer.

### Adding series together

`sum by (label)` adds series and keeps the named label:

```text
sum by (route) (rate(http_requests_total[5m]))
```

The order matters. The documentation says to [always take a rate() first, then aggregate](https://prometheus.io/docs/prometheus/latest/querying/functions/), because otherwise `rate()` cannot detect counter resets. If you first add ten servers' counters into one line and one server restarts, the line drops. `rate()` takes the drop for a reset of the whole sum and invents a large spike. The second program below shows it with numbers.

The share of failed requests is one rate divided by another:

```text
sum(rate(http_requests_total{status=~"5.."}[5m]))
/
sum(rate(http_requests_total[5m]))
```

`=~` matches a regular expression, so this counts every status from 500 to 599.

### Percentiles from a histogram

```text
histogram_quantile(0.99,
  sum by (le, route) (
    rate(http_request_duration_seconds_bucket[5m])))
```

From the inside: take the rate of every bucket, add the buckets of all servers while keeping `le` (the bucket limit) and `route`, then estimate the p99.

The word **estimate** matters. The histogram does not know where inside a bucket each request fell. For classic histograms the function [assumes they are spread evenly within the bucket](https://prometheus.io/docs/prometheus/latest/querying/functions/) and draws a straight line across it. If the limits are 1 and 2.5 seconds and the p99 falls in that bucket, the answer can be anywhere in between, however precise it looks. And if the quantile falls in the last bucket, `+Inf`, the answer is the upper limit of the bucket before it. A dashboard stuck at exactly 5 s usually means that the real value is higher.

So place bucket limits near the values you care about. If the promise is "99% under 300 ms", have a limit at 0.3.

### Never average percentiles

The average of ten servers' p99 values is not the p99 of anything: a server with 200 requests counts as much as one with 10,000. **Bucket counts can be added**, so add them first and compute the percentile afterwards, as `buckets.py` does below.

## What to put first

A dashboard with sixty graphs answers nothing at 3 in the morning. Start with a few.

| Method | Measures | Best for |
|---|---|---|
| Four golden signals | Latency, traffic, errors, saturation | A user-facing system |
| RED | Rate, errors, duration | Each request-serving service |
| USE | Utilisation, saturation, errors | Each resource |

Google's SRE book names the [four golden signals](https://sre.google/sre-book/monitoring-distributed-systems/) and says that if you can only measure four metrics of a user-facing system, focus on these. It adds two points that are easy to miss. Measure the latency of failed requests separately, because a fast error can make average latency look better while things get worse. And some failures look like success, such as a `200` reply with the wrong content.

[RED](https://grafana.com/blog/2018/08/02/the-red-method-how-to-instrument-your-services/) is rate (requests per second), errors and duration, the same three graphs for every service, so anyone on call can read a service they did not write. [USE](https://www.brendangregg.com/usemethod.html) says: for every resource (processor, disk, network, connection pool), check utilisation, saturation and errors.

Use RED to find **which service** is hurting users. Use USE to find **which resource** inside it has run out. A layout that works, top to bottom:

1. What users see: success share and p99 of the main journeys.
2. RED for each service, in the order a request travels.
3. Dependencies: calls in flight, circuit breaker state, fallbacks served.
4. Resources: USE for processors, pools and queues.

Row 3 is where the tools of [containing failure](https://sanoy24.github.io/system-design-academy-site/containing-failure/index.md) become visible. An open breaker or a rising count of fallbacks means users are getting a reduced product while the success share still looks perfect.

**Grafana** is the usual tool for drawing these. It stores none of the data: it [queries data sources](https://grafana.com/docs/grafana/latest/datasources/) such as a Prometheus server, a log store or a tracing system, and each panel on a dashboard is one such query.

## Logs

A **log** is a record of one event, written when it happens. It can carry any detail, which is its strength.

### Structured logs

A line such as `Payment failed for user 8812 after 3 tries` is pleasant for a person and poor for a machine. A **structured log** writes named fields, commonly as one JSON object per line:

```json
{"time":"2026-12-26T14:10:03.412Z","level":"error",
 "service":"payment","event":"charge_failed",
 "trace_id":"4bf92f3577b34da6a3ce929d0e0e4736",
 "order_id":"o_7731","tries":3,"reason":"timeout"}
```

Now "all failed charges with reason timeout, per minute" is a query and not a text search. Keep the field names the same in every service, and write times in UTC.

A program writes to standard output, and the platform ships the lines from every machine to one searchable store. A copy that lives only on one machine disappears with it.

### Levels

A **log level** says how serious an event is. The usual set:

| Level | Means | Example |
|---|---|---|
| debug | Detail for developing | The parsed request |
| info | Normal, worth keeping | Order created |
| warn | Odd, but handled | Retry succeeded |
| error | Something failed | Charge not completed |

Production records info and above, and can turn debug on for one service without a release. If `error` marks things needing no action, such as a wrong password, people stop reading errors.

### Correlation

One checkout produces lines in five services, mixed with thousands of others. A **correlation ID** is an identifier created at the first service, passed on with every call and message, and written in every log line. Searching for it returns one request's story. With tracing in place, the trace ID does this job.

Without it you match lines by time, and at 1,000 requests per second hundreds of requests share any given second.

### Volume, sampling and personal data

At 2,000 requests per second, 10 lines of 500 bytes per request is 10 MB a second, or about **860 GB a day**. Log **sampling** keeps only a share. Keep all errors and warnings, keep a small share of ordinary successes, and decide by trace ID so that a kept request has all its lines. After sampling you can no longer count events from logs, so counting belongs to metrics.

Sampling must never apply to an **audit log**, the record of who did what. That is a different product with its own retention and access rules.

Logs are also a common place for secrets to leak, because someone logs a whole request object. The [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) lists data that should usually be removed or masked, including passwords, access tokens, session identifiers, payment card data and sensitive personal data. Practical rules:

- Log named fields you chose. Never log a whole request, header set or user record.
- Mask in the logging library, not at each call site, so that one forgotten call does not leak.
- Give logs a retention period and limited access. A log store with personal data is a copy of your database with weaker protection.
- Escape user input. A newline inside a username can forge a log line. A JSON encoder handles this; string joining does not.

Managing the secrets themselves belongs to [security basics](https://sanoy24.github.io/system-design-academy-site/security-basics/index.md).

## Traces

Neither metrics nor logs show how the time of **one** request divides between services.

A **span** is one timed piece of work: it has a name, a start, a duration, a service, some attributes and a status. A **trace** is all the spans of one request. Every span except the first has a **parent**, the span that caused it, so a trace is a tree.

```mermaid
flowchart TB
  A["gateway: handle request"] --> B["checkout: handle request"]
  B --> C["inventory: handle request"]
  B --> D["payment: handle request"]
  D --> E["fraud check: outside API"]
```

1. The gateway receives a request with no trace information, so it creates a **trace ID** and the first span, the **root**.
2. It calls checkout and sends the trace ID and its own span ID with the request.
3. Checkout creates a span with that trace ID, naming the received span ID as parent.
4. Each further call does the same.
5. Every service sends its finished spans to a tracing system, which joins them by trace ID and draws the tree.

The diagram leaves out the client span around each call. The gap between it and the server span below is time on the network and in queues.

### Carrying the context

Passing those identifiers along is **context propagation**. The W3C [Trace Context](https://www.w3.org/TR/trace-context/) standard defines the HTTP header for it, so that tools from different vendors can join one trace:

```text
traceparent: 00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01
             |  |                                |                |
       version  trace ID, 16 bytes              parent ID, 8     flags
```

All fields are lowercase hexadecimal. An ID made only of zeros is invalid, and a header with an invalid ID must be ignored. The **parent ID** is the ID of the caller's span, so each hop replaces it and keeps the trace ID.

The last field holds bit flags. The lowest bit is **sampled**. When set, it says that the caller **may have** recorded this trace. When unset, the caller did not. It is a recommendation, not a command: a service can have reasons to decide differently, and a public entry point should not let strangers force it to record everything. Read the bit with a mask, not by comparing the text with `01`, because other bits may be set.

A second header, `tracestate`, carries extra data for particular vendors.

Propagation must cross every boundary, or the trace breaks in two:

- **HTTP and gRPC calls**: headers or metadata.
- **Messages**: put `traceparent` in the message headers, as [events](https://sanoy24.github.io/system-design-academy-site/event-driven/index.md) are consumed later by another process.
- **Threads and tasks inside one program**: the current span lives in per-thread or per-task storage, and handing work to a pool can lose it.
- **Outside services** will usually not report spans to you. Your client span still shows how long the call took.

### Clocks

Each span is timed by the machine that ran it, and [machine clocks disagree](https://sanoy24.github.io/system-design-academy-site/time-clocks/index.md). A server span can appear to start before the client span that called it. A span's **duration** is reliable when measured with the machine's monotonic clock. The **position** of spans from different machines is only as good as their clock synchronisation, which can be off by milliseconds or worse.

Tracing tools can correct part of this with a fact about calls: a request is sent before it is received, and a reply is sent before it arrives. Google's [Dapper](https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/) paper describes using it to bound the server's timestamps. So do not conclude anything from a few milliseconds of gap between two machines.

## Sampling traces

A request through ten services may create twenty or more spans. Keeping all of them often costs more than they are worth. OpenTelemetry's documentation notes that when most requests succeed quickly, [you do not need 100% of your traces](https://opentelemetry.io/docs/concepts/sampling/).

**Head sampling** decides when the trace starts, for example "keep 1 in 100", usually by a calculation on the trace ID. The decision travels in the sampled flag, so all services agree. It is cheap, because unwanted spans are never exported. Its weakness is that it knows nothing yet: it drops 99 of every 100 errors, the traces you most wanted.

**Tail sampling** decides after the request has finished. Every service exports every span to a collector, which waits, looks at the whole trace, and keeps it if it has an error, was slow, or falls in a random share. The price:

- All spans still cross the network.
- The collector holds them in memory while it waits.
- [All spans of one trace must reach the same collector instance](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md), so several collectors need routing by trace ID in front of them.
- A span that arrives after the decision wait can be lost or leave the trace incomplete.

Two warnings about numbers. First, **metrics computed inside your program are not affected by trace sampling**: the counter is increased for every request, kept or not. Second, numbers computed **from kept traces** are estimates. Head sampling gives an unbiased but noisy sample. Tail sampling gives a deliberately biased one, in which errors are far more common than in real life. To estimate from it, each trace must be weighted by the inverse of its chance of being kept. The third program below shows this.

## OpenTelemetry

With a library per vendor, changing vendor means instrumenting again. [OpenTelemetry](https://opentelemetry.io/docs/concepts/components/), often written OTel, is an open project that separates producing telemetry from storing it. It has four parts you need to know.

| Part | What it does |
|---|---|
| API | The calls your code makes: start a span, count something |
| SDK | The implementation: sampling, batching, exporting |
| Collector | A separate program that receives, processes, forwards |
| OTLP | The protocol telemetry is sent in |

The split between API and SDK matters for libraries. A database driver can call the API without forcing a vendor on you. If the application never sets up an SDK, the calls do nothing.

**OTLP**, the OpenTelemetry Protocol, has [default ports 4317 for gRPC and 4318 for HTTP](https://opentelemetry.io/docs/specs/otlp/).

The **Collector** is built as pipelines of [receivers, processors and exporters](https://opentelemetry.io/docs/collector/configuration/). This configuration receives OTLP, keeps interesting traces, and prints them:

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:4318
processors:
  tail_sampling:
    decision_wait: 10s
    policies:
      - name: errors
        type: status_code
        status_code: {status_codes: [ERROR]}
      - name: slow
        type: latency
        latency: {threshold_ms: 1000}
      - name: one-percent
        type: probabilistic
        probabilistic: {sampling_percentage: 1}
  batch: {}
exporters:
  debug: {}
service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [tail_sampling, batch]
      exporters: [debug]
```

A trace is kept if **any** policy wants it. A real setup exports to a tracing store in place of `debug`. This needs the "contrib" build of the Collector, and `127.0.0.1` accepts only local senders.

### What is mature, and where data goes

Maturity differs by signal and by language, so check the [status page](https://opentelemetry.io/status/) before relying on a part. At the end of 2026 it shows traces and metrics as stable for most major languages. Logs are uneven: stable in Java, .NET, C++ and Go, still in development in Python and JavaScript. **Profiles**, a fourth signal that records which code uses processor time and memory, is [at alpha](https://opentelemetry.io/docs/concepts/signals/profiles/).

OpenTelemetry does not store or draw anything. That is a **backend**: Prometheus for metrics, a log store for logs, and for traces a system such as [Jaeger](https://www.jaegertracing.io/docs/latest/), whose version 2 is built on the Collector (version 1 [reached end of life](https://www.jaegertracing.io/download/) at the end of 2025).

## Symptoms, causes and alerts

A **symptom** is something users feel: errors, slowness, missing results. A **cause** is why: a full disk, an exhausted pool, a bad release.

Alert a person on symptoms. An alert on checkout's error share being above 2% for 10 minutes fires whatever broke, including failures nobody predicted. "Processor above 80%" may be perfectly healthy, and silent while every request fails. Prometheus' own advice is to [alert on symptoms](https://prometheus.io/docs/practices/alerting/) that users feel, and to have as few alerts as possible.

Causes still belong on dashboards, and some deserve a **ticket**, a task for working hours, such as a disk that will be full in a week. A **page**, an alert that interrupts or wakes someone, should be urgent and need a human action.

How bad and for how long an error share must be before it pages is a calculation, based on how much failure you have decided to allow. That method is called burn-rate alerting, and it is in [SLOs and incidents](https://sanoy24.github.io/system-design-academy-site/slos-incidents/index.md).

## Build it

### A tracer over five services

This program runs five HTTP services, each on its own port (18110 to 18114), inside one process. They pass a real `traceparent` header. One hidden span is slow. Save it as `tracer.py`:

```python
import json, secrets, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import ProxyHandler, Request, build_opener

PORTS = {"gateway": 18110, "checkout": 18111, "inventory": 18112,
         "pricing": 18113, "payment": 18114}
SPANS = []                      # stands in for a tracing backend
context = threading.local()     # the current span of this thread
http = build_opener(ProxyHandler({}))


def parse(header):
    """Return (trace_id, parent_id, sampled), or None if unusable."""
    parts = (header or "").split("-")
    if [len(p) for p in parts] != [2, 32, 16, 2] or parts[0] != "00":
        return None
    _, trace_id, parent_id, flags = parts
    if any(c not in "0123456789abcdef" for c in "".join(parts)):
        return None
    if set(trace_id) == {"0"} or set(parent_id) == {"0"}:
        return None
    return trace_id, parent_id, bool(int(flags, 16) & 1)


class Span:
    def __init__(self, service, name, remote=None):
        self.service, self.name = service, name
        self.remote = remote            # parsed traceparent, if any

    def __enter__(self):
        self.parent = getattr(context, "span", None)
        if self.parent:
            self.trace_id = self.parent.trace_id
            self.parent_id = self.parent.span_id
        elif self.remote:
            self.trace_id, self.parent_id, _ = self.remote
        else:                           # we are the start of a trace
            self.parent_id = None
            self.trace_id = secrets.token_hex(16)
        self.span_id = secrets.token_hex(8)
        context.span = self
        self.start = time.perf_counter()
        return self

    def __exit__(self, *error):
        self.end = time.perf_counter()
        context.span = self.parent
        SPANS.append(self)


def call(service, target):
    with Span(service, f"call {target}") as span:
        header = f"00-{span.trace_id}-{span.span_id}-01"
        url = f"http://127.0.0.1:{PORTS[target]}/"
        request = Request(url, headers={"traceparent": header})
        with http.open(request, timeout=5) as reply:
            reply.read()


def log(event, **fields):
    span = context.span
    record = {"service": span.service, "event": event,
              "trace_id": span.trace_id, **fields}
    print(json.dumps(record, indent=1))


def work(service):
    if service == "gateway":
        time.sleep(0.005)
        call(service, "checkout")
    elif service == "checkout":
        for target in ("inventory", "pricing", "payment"):
            call(service, target)
    elif service == "inventory":
        with Span(service, "db SELECT stock"):
            time.sleep(0.030)
    elif service == "pricing":
        time.sleep(0.020)
    elif service == "payment":
        time.sleep(0.010)
        with Span(service, "fraud check (outside API)"):
            time.sleep(0.400)
            log("slow_dependency", dependency="fraud", waited_ms=400)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        service = self.server.service
        remote = parse(self.headers.get("traceparent"))
        with Span(service, "handle request", remote):
            work(service)
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *args):
        pass


def children(span):
    found = [s for s in SPANS if s.parent_id == span.span_id]
    return sorted(found, key=lambda s: s.start)


def self_time(span):
    """Time not covered by children. Assumes they run one by one."""
    inside = sum(c.end - c.start for c in children(span))
    return span.end - span.start - inside


def show(span, origin, depth=0):
    label = "  " * depth + f"{span.service}: {span.name}"
    print(f"{label:<46}{(span.start - origin) * 1000:6.0f}"
          f"{(span.end - span.start) * 1000:8.0f}"
          f"{self_time(span) * 1000:7.0f}")
    for child in children(span):
        show(child, origin, depth + 1)


servers = []
for name, port in PORTS.items():
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.service = name
    threading.Thread(target=server.serve_forever, daemon=True).start()
    servers.append(server)

front = f"http://127.0.0.1:{PORTS['gateway']}/"
with http.open(front, timeout=5) as r:
    r.read()
time.sleep(0.2)     # let the last handler finish its span

root = next(s for s in SPANS if s.parent_id is None)
print(f"\ntrace {root.trace_id}: {len(SPANS)} spans\n")
print(f"{'span':<46}{'start':>6}{'total':>8}{'self':>7}")
show(root, root.start)
worst = max(SPANS, key=self_time)
print(f"\nmost self time: {worst.service}, {worst.name!r}, "
      f"{self_time(worst) * 1000:.0f} ms")
for server in servers:
    server.shutdown()
    server.server_close()
```

One run. The IDs and timings vary, and times are in milliseconds:

```text
{
 "service": "payment",
 "event": "slow_dependency",
 "trace_id": "0b8e4e257b9d45c621d36882814c6457",
 "dependency": "fraud",
 "waited_ms": 400
}

trace 0b8e4e257b9d45c621d36882814c6457: 11 spans

span                                           start   total   self
gateway: handle request                            0     479      6
  gateway: call checkout                           6     473      2
    checkout: handle request                       7     471      0
      checkout: call inventory                     7      34      2
        inventory: handle request                  8      32      0
          inventory: db SELECT stock               8      32     32
      checkout: call pricing                      40      23      3
        pricing: handle request                   42      20     20
      checkout: call payment                      64     415      3
        payment: handle request                   66     412     10
          payment: fraud check (outside API)      76     401    401

most self time: payment, 'fraud check (outside API)', 401 ms
```

**Total time misleads.** The gateway span is the longest but spends only a few milliseconds itself. **Self time**, a span's duration minus the time covered by its children, finds the culprit: the fraud check holds about 400 ms. The log line carries the same trace ID, so from a slow span you can fetch the logs of exactly that request.

There is a second finding. Checkout calls inventory, pricing and payment **one after another**: in the run above they start at 7, 40 and 64 ms. Inventory and pricing do not depend on each other and could run together. The longest chain of work that decides the total is the **critical path**; speeding up anything outside it changes nothing.

`self_time` assumes children do not overlap. With parallel calls, merge their time intervals before subtracting.

### Percentiles and counter resets

This program computes the same p99 three ways for one healthy and one sick server, then shows the two counter mistakes. Save it as `buckets.py`:

```python
import math, random

BOUNDS = [0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, math.inf]


def exact(values, q):
    ordered = sorted(values)
    return ordered[math.ceil(q * len(ordered)) - 1]


def histogram(values):
    """Cumulative counts: how many observations are <= each bound."""
    return [sum(v <= b for v in values) for b in BOUNDS]


def quantile(q, counts):
    """What histogram_quantile() does for classic buckets."""
    rank = q * counts[-1]
    i = next(i for i, c in enumerate(counts) if c >= rank)
    if BOUNDS[i] == math.inf:
        return BOUNDS[i - 1]
    low = BOUNDS[i - 1] if i else 0.0
    below = counts[i - 1] if i else 0
    inside = counts[i] - below
    return low + (BOUNDS[i] - low) * (rank - below) / inside


def increase(samples):
    """Growth of a counter. A drop means the process restarted."""
    total = 0
    for before, after in zip(samples, samples[1:]):
        total += after - before if after >= before else after
    return total


rng = random.Random(7)
a = [rng.uniform(0.02, 0.09) for _ in range(9800)]   # healthy server
b = [rng.uniform(0.80, 2.40) for _ in range(200)]    # sick server

p99a, p99b = exact(a, 0.99), exact(b, 0.99)
print(f"p99 of server A             {p99a:6.3f} s  (9,800 requests)")
print(f"p99 of server B             {p99b:6.3f} s  (200 requests)")
print(f"average of the two p99s     {(p99a + p99b) / 2:6.3f} s")
print(f"true p99 of all requests    {exact(a + b, 0.99):6.3f} s")
summed = [x + y for x, y in zip(histogram(a), histogram(b))]
print(f"p99 from summed buckets     {quantile(0.99, summed):6.3f} s")

print("\nrequests_total, one sample every 15 s")
one = [100, 400, 700, 1000, 1300]
two = [900, 1200, 1500, 50, 350]        # restarted after 1,500
total = [x + y for x, y in zip(one, two)]
print("server 1        ", one, "increase", increase(one))
print("server 2        ", two, "increase", increase(two))
print("sum of increases", increase(one) + increase(two))
print("summed series   ", total)
print("increase of the summed series", increase(total))
```

```text
p99 of server A              0.089 s  (9,800 requests)
p99 of server B              2.379 s  (200 requests)
average of the two p99s      1.234 s
true p99 of all requests     1.640 s
p99 from summed buckets      1.676 s

requests_total, one sample every 15 s
server 1         [100, 400, 700, 1000, 1300] increase 1200
server 2         [900, 1200, 1500, 50, 350] increase 950
sum of increases 2150
summed series    [1000, 1600, 2200, 1050, 1650]
increase of the summed series 2850
```

The average of the two p99s is wrong by 0.4 s, and with other traffic could err the other way. The summed buckets give 1.676 s, close to the true 1.640 s. The remaining error comes from drawing a straight line across the bucket from 1 to 2.5 s.

For the counters, the right answer is 2,150. Adding first gives 2,850: the summed line drops from 2,200 to 1,050, the function takes that for a restart from zero, and counts 1,050 requests that never happened. (Unlike Prometheus, this function does not extrapolate.)

### Head sampling against tail sampling

One hundred thousand traces, about 0.2% with an error and 1% slow. Save it as `sampling.py`:

```python
import random

rng = random.Random(42)
TRACES = 100_000
traces = []
for _ in range(TRACES):
    error = rng.random() < 0.002
    slow = rng.random() < 0.01
    traces.append((error, slow))


def report(name, kept):
    errors = sum(e for e, _ in kept)
    slow = sum(s for _, s in kept)
    print(f"{name:<6}kept {len(kept):>5}  errors {errors:>3}"
          f"  slow {slow:>4}  error share {errors / len(kept):6.2%}")


report("all", traces)
head = [t for t in traces if rng.random() < 0.01]
report("head", head)
tail = [t for t in traces if t[0] or t[1] or rng.random() < 0.01]
report("tail", tail)

# Weight each kept trace by 1 / (its chance of being kept).
errors = sum(1 for t in tail if t[0])
weight = sum(1 if t[0] or t[1] else 100 for t in tail)
print(f"\ntail, re-weighted error share {errors / weight:6.2%}")

rate, spans, seconds, size = 2_000, 20, 30, 500
held = rate * spans * seconds
gb = held * size / 1e9
print(f"tail buffer: {held:,} spans, about {gb:.1f} GB")
```

```text
all   kept 100000  errors 177  slow 1001  error share  0.18%
head  kept  1060  errors   2  slow   16  error share  0.19%
tail  kept  2172  errors 177  slow 1001  error share  8.15%

tail, re-weighted error share  0.18%
tail buffer: 1,200,000 spans, about 0.6 GB
```

Head sampling kept 2 of 177 errors, so a reported failure will almost certainly have no trace. Tail sampling kept all 177 with about twice the storage, but its raw error share, 8.15%, is 45 times the truth. Weighting repairs it.

The last line is the price. At 2,000 traces a second with 20 spans each, a 30-second wait holds 1.2 million spans in memory. The 500 bytes per span is an assumption, and real memory use includes overheads.

## Worked example: "checkout is slow"

Return to the opening, with example numbers.

**1. Is it real, and since when?** The top row shows checkout's p99 rising from 400 ms to 3.2 s at 14:05. Its error share rose from 0.1% to 0.9%. The p50 barely moved, from 280 to 290 ms. So most users are fine and a slice is very slow. An average would have hidden this.

**2. Which service?** RED per service, side by side:

| Service | p99 before | p99 now |
|---|---|---|
| inventory | 40 ms | 45 ms |
| pricing | 30 ms | 30 ms |
| payment | 250 ms | 3,100 ms |

Payment is the suspect. Checkout is slow because it waits for payment.

**3. Where inside it?** The engineer opens several slow traces of checkout, found by filtering for duration above 2 s. In each, a span "acquire database connection" in payment takes about 2.9 s. The fraud check after it takes its usual 180 ms, and the query its usual 20 ms. The database is not slow. Requests are waiting for a [connection from the pool](https://sanoy24.github.io/system-design-academy-site/connections-timeouts/index.md).

**4. Which instances?** Spans carry the instance and the release version as attributes. Every slow trace ran on one of payment's 20 instances, the only one on version 2.18, deployed at 14:02 as the first step of a gradual release. That explains the slice: this instance gets 5% of the traffic. USE for its pool: utilisation 100%, saturation about 180 requests waiting, errors 10 acquire timeouts a second.

**5. Why?** In the slow traces, the fraud check comes **after** the connection is acquired. In traces from version 2.17 it comes before. A log line with one of the trace IDs confirms it: `connection held 200 ms`. The new code keeps a connection during a call that does not need one. Each instance has 10 connections and gets 60 requests a second. Holding a connection for 200 ms in place of 20 ms cut the pool's limit from 10 / 0.02 = 500 to 10 / 0.2 = **50** requests per second. That is [Little's law](https://sanoy24.github.io/system-design-academy-site/latency-throughput/index.md#little-s-law). The other 10 a second wait until the 3-second limit and fail, which is 10 of the 1,200 requests payment gets each second, or 0.8%.

**6. Act.** Roll back 2.18, confirm that p99 returns, then fix the code.

Metrics found the service and the time, traces found the span and the instance, and a log line confirmed the reason. The trace ID and the version attribute linked them.

## Trade-offs

| Choice | You gain | You pay |
|---|---|---|
| More labels | Sharper questions | Series multiply |
| More histogram buckets | Better percentiles | One series per bucket |
| Debug logs on | Detail | Storage, noise, leak risk |
| Head sampling | Low overhead | Rare failures missed |
| Tail sampling | Errors and slow kept | Memory, routing, traffic |
| Auto-instrumentation | Fast coverage | Generic span names |

One program on one server needs only structured logs, a few metrics and an outside uptime check. Tracing earns its cost when a request crosses processes, and tail sampling when head sampling misses the traces you need.

Telemetry can also hurt. Export it asynchronously, from a bounded buffer that drops data when full, so a stalled logging backend never stalls checkout. And monitoring on the same infrastructure as the service goes dark with it, so keep one check outside.

## In real systems

**Google Dapper.** Google's tracing system needed little work from application developers because it instrumented a small number of common libraries, and it sampled. The [paper](https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/) reports that for high-volume services a sampling rate as low as 1/1024 still gave an adequate amount of trace data.

**Google SRE.** The [monitoring chapter](https://sre.google/sre-book/monitoring-distributed-systems/) warns that with an average latency of 100 ms at 1,000 requests per second, 1% of requests might easily take 5 seconds.

**Prometheus.** Besides scraping and PromQL, it can attach **exemplars** to histograms: example trace IDs that let you jump from a slow bucket on a graph to a trace in it. This is [behind a feature flag](https://prometheus.io/docs/prometheus/latest/feature_flags/) at the time of writing.

**OpenTelemetry Collector.** Its [tail sampling processor](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/processor/tailsamplingprocessor/README.md) waits 30 seconds by default (`decision_wait`) and keeps 50,000 traces in memory by default (`num_traces`). At 2,000 new traces a second, 30 seconds of waiting means 60,000 traces, more than that default, so old ones would be dropped early. Check both settings against your own traffic.

## Common mistakes

**Averaging percentiles across servers.** The number is not a percentile of anything. Add bucket counts, then compute.

**Summing counters before `rate()`.** A single restart creates a false spike.

**A label with user or order IDs.** Series multiply without limit until the monitoring system fails.

**Buckets that stop below the problem.** If the largest finite limit is 1 s, a 30-second outage is reported as a p99 of 1 s.

**Logging whole objects.** Tokens and personal data end up in a store that many people can read.

**Dropping the context at a queue or thread pool.** Traces stop exactly where the delay begins.

**Trusting sampled traces for counts.** 8% of kept traces failing may mean that 0.18% of requests did.

## Exercises

### 1. Choose the type

For each, choose counter, gauge or histogram: orders placed; jobs waiting in a queue; size of uploaded files; cache hits; database connections in use.

<details><summary>Solution</summary>

Orders placed: counter. Jobs waiting: gauge. Upload size: histogram, for the spread. Cache hits: counter (plus one for misses, so the hit rate divides two rates). Connections in use: gauge. A gauge can miss a short spike between scrapes, so add a histogram of the time spent acquiring a connection, which records every event.

</details>

### 2. Price a label

A histogram with 10 buckets plus `_sum` and `_count` has labels for 15 routes and 4 status classes, on 20 instances. How many series? A colleague wants to add `customer_tier` (3 values), and then `customer_id` (50,000 values). What do you say?

<details><summary>Solution</summary>

15 × 4 × 20 = 1,200 combinations, times 12 series each = **14,400**. With `customer_tier` it becomes 43,200, which is a real cost but buys a useful question. With `customer_id` the ceiling is 14,400 × 50,000 = 720 million. Refuse it. Put the customer ID on spans and log lines, where it costs one field per event.

</details>

### 3. Break the trace

In `tracer.py`, change `call` so that no `traceparent` header is sent when the target is `pricing` (use `headers={}` for it). Predict what the program prints for the pricing spans.

<details><summary>Solution</summary>

Use `headers={} if target == "pricing" else {"traceparent": header}`. Pricing finds no context and starts a new trace. The tree loses `pricing: handle request`, and the self time of `checkout: call pricing` rises to about 23 ms, because no child explains it. The count still says 11, since the program counts spans from both traces. In a real system this looks like an unexplained slow call, plus many one-span traces in the other service.

</details>

### 4. Design it

You have a web service, a queue and a worker that sends invoices. Users report that invoices sometimes arrive an hour late. What do you instrument?

<details><summary>Solution</summary>

Metrics: age of the oldest message in the queue (a gauge), and a histogram of the time from order creation to invoice sent, with limits up to hours. The second is the symptom users feel, so alert on it. Also counters of messages consumed, failed and redelivered.

Logs: structured lines with the trace ID, the order ID and the attempt number.

Traces: put `traceparent` in the message headers, so the producer and consumer spans join. A delay of an hour appears as the gap between publish and consume. With tail sampling such a trace is a problem, since it lasts far longer than the decision wait. Record the queue delay as an attribute on the consumer span and in the histogram instead of relying on one complete trace.

</details>

## Check your understanding

```quiz
? Ten servers report p99 values. Nine say 100 ms and one says 4 s. A dashboard shows their average, 490 ms. What is the p99 of the service?
% Scenario
- 490 ms, the mean of the ten values :: Percentiles cannot be averaged. The number ignores how many requests each server handled.
- 4 s, the worst server :: It could be far lower if the sick server receives little traffic.
+ Unknown from these numbers :: Yes. You need the underlying distribution, such as bucket counts from every server.
- 100 ms, the value most servers report :: The slow server's requests may well be more than 1% of the total.
! What would you need to add together?
@ percentiles

? Which label is safe to add to a request counter?
- The customer's email address :: One series per customer, and personal data in the metrics store.
+ The route template, such as `/orders/{id}` :: Yes. There are only as many values as you have routes.
- The full URL including the order number :: Every order creates new series.
- The exception message text :: Messages often contain IDs and values, so they are unbounded.
@ cardinality

? A service's p99 graph has read exactly 2.5 s for an hour. The largest finite bucket is 2.5. What is the best reading?
% Debugging
- Every one of the slow requests takes exactly 2.5 s :: The function cannot report anything above that limit.
+ The p99 is 2.5 s or far higher :: Yes. A quantile in the `+Inf` bucket is reported as the previous limit.
- The histogram is broken and should be deleted :: It works as designed. It needs higher limits.
- Traffic stopped, so the value froze :: With no traffic the rate is zero and the result is not a number.
@ histograms

? Why write `sum(rate(x[5m]))` and not `rate(sum(x)[5m:])`?
- The second form is only slower :: It also gives wrong results.
+ One restart would look like a reset of the sum :: Yes. Apply `rate` to each series, where resets can be seen.
- `sum` cannot be applied to counters, only to gauges :: It can, but the order matters.
- The first form keeps all labels :: `sum` without `by` removes them all.
@ PromQL

? A request arrives with `traceparent: 00-4bf9…4736-00f067aa0ba902b7-00`. What does the final `00` mean?
- The request failed :: The header carries no result.
+ The caller recorded nothing :: Yes. The sampled bit is not set. The service may still decide for itself.
- The header is invalid and the service must ignore it :: Zero flags are valid. All-zero trace or parent IDs are invalid.
- This is version 00 of the trace ID :: The version is the first field.
@ context propagation

? A team uses 1% head sampling. A customer reports one failed payment from this morning. What are the chances of having its trace?
% Scenario
- Certain, because errors are always kept :: Head sampling decides before anyone knows there will be an error.
+ About 1 in 100 :: Yes. The decision was made at the start, at random.
- About 99 in 100 :: That is the chance of not having it.
- Zero, because payments are never sampled :: Nothing excludes them.
@ sampling

? Which alert should wake someone at night?
- Processor use above 80% for five minutes :: It may be healthy, and it is a possible cause, not a symptom.
- One error line appeared in a log :: Single errors are normal and need no action at night.
+ 5% of checkouts have failed for ten minutes :: Yes. Users are hurt now and someone can act.
- A disk will be full in about two weeks :: Important, but a ticket for working hours.
@ alerting

? A trace shows a server span starting 3 ms before the client span that called it. Explain.
% Debugging
= The two spans were timed on different machines whose clocks disagree by at least a few milliseconds. Each duration is still usable, but positions across machines are approximate. A request is sent before it is received, so a tool can shift the server span to fit inside the client span.
! Who measured each start time?
@ clocks

? Design challenge: you run tail sampling on three collector instances behind a round-robin load balancer. Kept traces are often missing spans. Why, and what would you change?
% Design challenge
= Spans of one trace are spread across the three instances, so each sees only part of it and decides on that part. All spans of a trace must reach the same instance: put a first layer of collectors in front that routes by trace ID, or use a load balancer that hashes on the trace ID. Also check that the decision wait is longer than the slowest normal request, and that the number of traces held in memory is larger than the arrival rate times the wait.
@ sampling
```

## Summary

- **Metrics** say that something is wrong and since when. **Logs** say what happened. **Traces** say where one request spent its time.
- **Counters** are read with `rate()`, **gauges** as they are, **histograms** with `histogram_quantile()`. Take rates before sums, and never average percentiles.
- Every combination of label values is a series. **Cardinality** is a product, so keep unbounded values out of labels.
- **Structured logs** with a shared ID can be searched. Secrets and personal data must be kept out of them.
- **Context propagation** carries the trace ID and parent span ID in `traceparent`. One boundary that drops it splits the trace.
- **Head sampling** is cheap and blind. **Tail sampling** keeps what matters and needs memory and routing.
- Start dashboards with what users feel, and page people for symptoms.

You can now see what a system does. But how much failure is acceptable, when should a person be woken, and what happens in the first ten minutes after that? Those questions are the subject of [SLOs and incidents](https://sanoy24.github.io/system-design-academy-site/slos-incidents/index.md).

## Mastery checklist

```checklist
I can choose between a counter, a gauge and a histogram and say why
I can multiply out the series count of a metric and spot an unbounded label
I can write queries for request rate, error share and p99, in the right order
I can explain how a classic histogram percentile is estimated and when it misleads
I can write a structured log line and name data that must never be in it
I can read a `traceparent` header and follow it through a call and a message
I can compare head and tail sampling and re-weight a biased sample
I can find the span with the most self time in a trace and say what to check next
```
