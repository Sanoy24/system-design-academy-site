# Design: Video Streaming, Then YouTube Scale

> Design YouTube: adaptive bitrate, segments and playlists, parallel transcoding, AV1 or H.264, a CDN, exact deletes, live video, tests and monthly cost.

Source: https://sanoy24.github.io/system-design-academy-site/design-video/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The key idea
> Cut the film into small files that never change. The network near the viewer can deliver them, and the player can choose the quality.

Ben starts a film on the train. The picture is sharp. Then the train enters a tunnel, the network drops to a tenth of its speed, and the film goes on. It looks a little softer for a minute. Ben does not notice.

Nobody at the company did anything in that minute. No server knew about the tunnel. And if the servers that started the film had all been switched off, Ben would have seen the end anyway.

Now look at the other side. Ana uploads a film of four hours. To make it ready for every screen and every network, one strong machine works for three hours. Ana's audience is waiting, and it can be watched after a few minutes.

Both tricks have the same source: **the film is not a film any more**. It is thousands of small files, each a few seconds long, that know nothing of each other. That makes it possible to send them, to choose between them, to lose them and to make them side by side. And it makes a new kind of error possible, where one of the thousand is missing and everybody says "done".

## What you will learn

By the end of this chapter you should be able to:

- Explain how a player changes the quality in the middle of a film without asking a server, and compare the rules that it can follow.
- Cut a long film into parts, encode them on many machines, and prove that no picture and no sound is missing or doubled at the joins.
- Find the last of 264 jobs when they end at the same moment, and survive an encoder that dies, or worse, one that is slow and comes back.
- Decide with a price list which videos deserve a newer format, and when to decide it.
- Say what the length of a segment costs, in waiting and in dollars.
- Keep films running while the API, the database or all encoders are down.
- Describe what changes for live video, for films that people pay for, and at the size of YouTube.

You need [image hosting](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md) and [schedulers and workflows](https://sanoy24.github.io/system-design-academy-site/schedulers-workflows/index.md). When an older idea returns, this chapter says in a sentence what it is.

## Start with a book in slices

A publisher prints a very long book for readers all over the country. Some have good eyes, some need large print. So there are four editions. Page 200 begins with the same word in each of them.

The book is not sold as one block. It is sold in **slices of ten pages**. A reader takes slice 7 in small print, finds it too dark on the train, and takes slice 8 in large print. The story goes on without a gap, because every edition is cut at the same words.

The slices lie in every bookshop. The publisher is not asked when somebody takes one.

And the printing? One press would need weeks. So the text is given to 240 presses, and each prints a few slices in all four editions. The book goes on sale when the last slice is there. **Somebody has to notice that it is the last one.**

The comparison breaks in one place. A reader who waits for a slice looks out of the window. A viewer who waits for two seconds may leave. People begin to give up when a video [takes more than two seconds to start](https://www.eurekalert.org/news-releases/803145), and whoever sees it stop for 1% of its length watches 5% less of it.

## Your turn first

Take 30 to 45 minutes with the problem before you read on. Decide who chooses the quality, and what happens if one of the machines that convert a film dies.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#video*

## Understand the problem

The request is: "People upload videos. Others watch them on phones, laptops and televisions, over fast and slow networks." The brief adds the numbers: 5 million people a day watch 30 minutes each. 50,000 new videos arrive each day, 10 minutes long on average and 4 hours at most. A new video can be watched 10 minutes after its upload, also the longest. Half of all videos are played fewer than 40 times.

| Question | Answer we assume | What it changes |
|---|---|---|
| Live, or uploaded first? | Uploaded first | A film can be cut and made in parallel. [Later](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#what-if-it-is-live) we go live |
| How soon does a video start? | Within 2 seconds on a usual network | The first segment must be small |
| Which devices? | Everything that plays H.264. Seven of ten can also play AV1 | Two formats, not one |
| May a video be watched before all of it is ready? | No | There is one moment at which it appears |
| How fast does a delete work? | New plays at once, running ones within 10 minutes | A ticket alone is not enough |
| Do people continue where they stopped? | Yes, on every device | The player reports its position |
| Must the number of views be exact? | No. A few seconds of counts may be lost | We count in memory |

**Functional requirements**: upload a video, also over a bad network; watch it in a quality that fits the network; jump to any place; continue on another device; see the number of views; delete it.

**Non-functional requirements:**

- **It starts within 2 seconds** for most people, and stands still for less than 0.5% of the time.
- **A film that runs goes on**, whatever happens to our own servers.
- **Starting a film works 99.95% of the time.** That is 22 minutes of failure in a month.
- **Nobody ever sees half a film.** A missing or doubled part is an error, not a delay.
- **An uploaded original is never lost.**

Out of scope: recommendations, comments (a [feed](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md) and its counters solve them), advertisements, and the recognition of forbidden material, for which the [security section](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#security-and-abuse) shows only the place.

### Words

| Word | Meaning here |
|---|---|
| **Codec** | A way to compress moving pictures. **H.264** plays everywhere. **AV1** is newer, needs fewer bytes and much more work |
| **Bitrate** | How many bits one second of video has. 3 Mbit/s are 1.35 GB for each hour |
| **Quality** | One version of a film: a picture size with its bitrate, such as 720p. All of them together are often called the **ladder** |
| **Frame** | One single picture. A film has 24 or more a second |
| **Key frame** | A frame that is stored whole. The others only say what changed. A player can begin only at a key frame |
| **Segment** | 6 seconds of one quality, in a file that begins with a key frame |
| **Playlist** | A text file with the names of all segments in order |
| **Part** | One minute of the film, the work of one encoder at a time |
| **Build** | All parts of one film in one codec |
| **Encode** | Make the compressed version. From an existing video this is also called **transcoding** |

## Estimate the size

How large is a video, and how long does it take to make one? That depends on the pictures, so there is no honest answer without a measurement. The table comes from four scenes, together 48 seconds, of the free film [Tears of Steel](https://mango.blender.org/about/), encoded by [FFmpeg](https://ffmpeg.org/) on a laptop on battery. The film is wider than a television, 1,920 by 800, so a full 1080p picture has 35% more points and needs more of everything.

| Quality | H.264: Mbit/s, work | AV1: Mbit/s, work | How good, H.264 and AV1 |
|---|---|---|---|
| 360p | 0.52, 0.74 | 0.38, 1.92 | 74 and 76 |
| 480p | 0.82, 0.98 | 0.54, 3.07 | 84 and 85 |
| 720p | 1.52, 1.57 | 0.87, 3.73 | 92 and 92 |
| 1080p | 2.95, 2.88 | 1.63, 6.90 | 96 and 96 |
| **All four** | **5.81, 6.17** | **3.42, 15.62** | |

"Work" is the processor time in seconds for each second of video. "How good" is [VMAF](https://github.com/Netflix/vmaf), a score by Netflix that predicts how people judge a picture, from 0 to 100, seen here on a 1080p screen. The commands were `-c:v libx264 -preset medium -crf 23` and `-c:v libsvtav1 -preset 6` with `-crf 30` for 1080p and 32 for the others, a key frame every two seconds. `crf` asks for equal quality and lets the bitrate follow. So a quiet scene becomes small and a storm large.

Two things to remember: at the same quality **AV1 needs over 40% fewer bytes** in the two large sizes, and **two and a half times the work**.

`size.py` puts this together with the brief. An original from a phone has 8 Mbit/s here, and people see 2.3 Mbit/s on average, sound included. The peak is 3 times the average.

```python
DAY, PEAK = 86_400, 3
PEOPLE, MINUTES, UPLOADS, LENGTH = 5e6, 30, 50_000, 10   # minutes
SEEN, ORIGINAL = 2.3, 8                        # Mbit/s
H264, AV1 = (.52, .82, 1.52, 2.95), (.38, .54, .87, 1.63)
SOUND, CORES = .128, 6.17                      # core-seconds a second


def show(name, value, unit):
    print(f"{name:43}{value:>11,.1f} {unit}")


if __name__ == "__main__":
    hours = PEOPLE * MINUTES / 60
    new = UPLOADS * LENGTH / 60
    show("hours watched a day, millions", hours / 1e6, "")
    show("hours uploaded a day", new, "")
    show("  watched for each hour uploaded", hours / new, "hours")
    print()
    viewers = hours / 24 * PEAK
    show("people watching at the peak", viewers, "")
    show("  their traffic", viewers * SEEN / 1e6, "Tbit/s")
    show("  segments of 6 s, picture and sound", viewers / 3,
         "a second")
    show("bytes sent in 30 days",
         hours * 30 * 3600 * SEEN / 8 / 1e9, "PB")
    show("reports of the players, one each 30 s", viewers / 30,
         "a second")
    show("plays started, 5 a person", PEOPLE * 5 / DAY * PEAK,
         "a second")
    print()
    show("uploads, peak", UPLOADS / DAY * PEAK, "a second")
    show("  their traffic", new * 3600 / DAY * PEAK * ORIGINAL / 1e3,
         "Gbit/s")
    show("cores to encode, on average", new * 3600 / DAY * CORES, "")
    show("  at the peak", new * 3600 / DAY * CORES * PEAK, "")
    year = new * 365 * 3600 / 8 / 1e9          # PB for each Mbit/s
    show("originals, a year", year * ORIGINAL, "PB")
    show("four qualities and sound, a year",
         year * (sum(H264) + SOUND), "PB")
```

```text
hours watched a day, millions                      2.5 
hours uploaded a day                           8,333.3 
  watched for each hour uploaded                 300.0 hours

people watching at the peak                  312,500.0 
  their traffic                                    0.7 Tbit/s
  segments of 6 s, picture and sound         104,166.7 a second
bytes sent in 30 days                             77.6 PB
reports of the players, one each 30 s         10,416.7 a second
plays started, 5 a person                        868.1 a second

uploads, peak                                      1.7 a second
  their traffic                                    8.3 Gbit/s
cores to encode, on average                    2,142.4 
  at the peak                                  6,427.1 
originals, a year                                 11.0 PB
four qualities and sound, a year                   8.1 PB
```

Read it as a designer:

- **Every hour uploaded is watched for 300 hours.** Whatever makes the watched bytes smaller may cost a lot of work once.
- **0.7 Tbit/s at the peak.** A server with a 10 Gbit/s connection feeds 4,300 people. 73 such servers in one place would only move the problem to the lines that lead there.
- **104,000 files a second** go out. No program of ours should be asked for any of them.
- **Everything else is small.** 868 starts a second and 10,000 reports are work for some servers and one database.
- **Encoding is the largest computer in the system**: 2,100 cores all day and 6,400 at the peak, for the first format alone.
- **Originals need more space than all four qualities together.**

## Define the API

Uploading has three steps. The bytes never pass through our servers.

```text
POST /v1/videos
Idempotency-Key: 0f6c3a1e-9f0b-4a53-9a43-6a3f0f3f7b10
{"title": "Harbour, four hours", "bytes": 14400000000,
 "type": "video/mp4"}

201 Created
{"id": "7301", "piece_bytes": 16777216,
"pieces": [{"n": 1, "put": "https://up.example.com/7301/...&sig=..."},
            ...]}
```

Each address is **signed**: it allows one `PUT` of one piece for a few hours, and nothing else, [as with photos](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#define-the-api). Object storage can put pieces together, which is called a **multipart upload**. Amazon's S3 allows [10,000 pieces of 5 MB or more](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html). With 16 MB our longest film has 859. The app sends four at a time. When the network fails, it repeats one piece and not 14 GB. The first answer has 100 addresses, and `GET /v1/videos/7301/pieces?from=101` gives more.

```text
POST /v1/videos/7301/uploaded
{"pieces": [{"n": 1, "etag": "\"9b2cf5...\""}, ...]}

202 Accepted
{"id": "7301", "state": "working"}

GET /v1/videos/7301
200 OK
{"id": "7301", "title": "Harbour, four hours", "state": "working",
 "done": 0.61, "views": 0}
```

202 means: accepted, but not ready. `done` is the share of the parts that exist, so the app can show a bar.

```text
POST /v1/videos/7301/plays
{"formats": ["h264", "av1"]}

200 OK
Set-Cookie: ticket=...; Domain=example.com; Path=/7301; Secure
{"play": "5d0c...", "continue_at": 1284, "report_every": 30,
 "hosts": ["v1.example.com", "v2.example.com"],
 "list": "/7301/h264+av1.m3u8"}
```

This is the only request that a viewer must have answered by us. The rest are files. The cookie is the **ticket**: a signed text that says "may read everything under `/7301/` for two hours". CDNs check it at the edge without asking us. Amazon's CloudFront calls it a signed cookie, and [recommends it for exactly this case](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-choosing-signed-urls-cookies.html), "all of the files for a video in HLS format". Signing thousands of addresses one by one would make a new playlist for each viewer.

```text
POST /v1/plays/5d0c.../reports
{"at": 1314, "seen": 30, "waited_ms": 0, "quality": "720p"}

204 No Content
```

`at` is the place in the film, `seen` how many seconds were watched in this play so far. A report that is lost is not repeated: the next one contains everything. In the last hour of a ticket, the answer brings a new one.

```text
DELETE /v1/videos/7301     -> 204, also when repeated
```

| Answer | When | What the app does |
|---|---|---|
| 400 | No title, or a type that is not video | Show it. Do not repeat |
| 401 | Login missing or ended | Log in, repeat with the same key |
| 404 | No such video, deleted, or not yours to change | Say that it was removed |
| 409 | Not ready to be watched yet | Show `done`, ask again after 10 s |
| 413 | Over 100 GB or 4 hours | Say so before the upload |
| 429 | Too many uploads today | Wait for `Retry-After` |
| 503 | Database or API away | Starting: try again after 1, 2, 4 s plus a random part. Running films do nothing |
| 403 from the CDN | Ticket ended | Start a new play at the same place |

## Hard decision 1: who chooses the quality?

The server could choose. It would have to know how fast Ben's network is, how much Ben's player still has, and when the train reaches the tunnel. The player knows the first two without asking anybody. So the **player chooses, for each segment again**. This is **adaptive streaming**. The servers only offer the choice.

For this, all qualities must be cut at the same moments. The standard for playlists, [HLS](https://www.rfc-editor.org/rfc/rfc8216), demands it: "Matching content in Variant Streams MUST have matching timestamps." So every quality gets a key frame every two seconds and a new file every six, wherever the scenes change.

```text
#EXTM3U
#EXT-X-INDEPENDENT-SEGMENTS
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Original",DEFAULT=YES,
  URI="h264/sound.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=1100000,RESOLUTION=640x360,AUDIO="a",
  CODECS="avc1.4d401e,mp4a.40.2"
h264/360p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080,AUDIO="a",
  CODECS="avc1.640028,mp4a.40.2"
h264/1080p.m3u8
```

This is the first playlist, with two of its qualities. Lines that begin with a space belong to the line before and are broken here only for the page. `BANDWIDTH` is the peak of a quality, not its average. Each name leads to a second playlist with the segments:

```text
#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:6
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-MAP:URI="1-1/1080p/init.mp4"
#EXTINF:6.000,
1-1/1080p/0000.m4s
...
#EXTINF:6.000,
2-2/1080p/0010.m4s
...
#EXT-X-ENDLIST
```

`init.mp4` is a small header that the decoder needs once. The sound has segments of its own, so it is stored once and not in every quality. A second language is then only a second list. The same segment files also work with [DASH](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API/DASH_Adaptive_Streaming), the other common kind of playlist.

### Which rule should the player follow?

The player keeps a **buffer**, here up to 30 seconds of video that has arrived and was not shown yet. As long as something is in it, nobody notices the network. `player.py` lets five rules watch the same film of 20 minutes over the same 300 bad networks. Each network has a usual speed between 1 and 8 Mbit/s, weak phases with a tenth to a third of that, and gaps with nothing at all, like a phone on a train.

```python
import random
from statistics import mean

RUNGS = [.65, .95, 1.65, 3.08]      # Mbit/s with sound, 360p to 1080p
SECONDS, FULL, FILM = 6, 30, 1200           # segment, buffer, film


def network(seed):
    """Mbit/s for each tenth of a second, like a phone on a train."""
    r = random.Random(seed)
    usual, speed, left = r.uniform(1, 8), 0, 0
    while True:
        if left <= 0:
            kind = r.random()
            speed = (0 if kind < .04 else usual * r.uniform(.1, .3)
                     if kind < .16 else usual * r.uniform(.6, 1.4))
            left = r.uniform(2, 8) if speed == 0 else r.uniform(5, 40)
        left -= .1
        yield speed


def highest(limit):
    return max([i for i, rate in enumerate(RUNGS) if rate <= limit],
               default=0)


def always(rung):
    return lambda speed, buffer: rung


def by_speed(speed, buffer):                 # what the last one had
    return highest(speed * .8)


def by_buffer(speed, buffer):                # full: high, empty: low
    if buffer < 8:
        return 0
    return min(3, int((buffer - 8) / (FULL - 14) * 4))


def by_both(speed, buffer):
    if buffer < 8:
        return highest(speed * .5)               # careful
    return highest(speed * (.8 if buffer < 20 else 1.1))


def watch(choose, seed, seconds=SECONDS, gives_up=False):
    line = network(seed)
    clock = buffer = stalled = speed = 0
    start, got, rungs = None, 0, []
    while got < FILM:
        while start is not None and buffer > FULL - seconds:
            next(line)                           # full: wait a little
            clock += .1
            buffer -= .1
        rung = choose(speed, buffer) if rungs else 0
        bits, began = RUNGS[rung] * seconds, clock
        clock += .1                          # the way there and back
        buffer -= .1 if start is not None else 0
        while bits > 0:
            got_now = next(line) * .1
            bits -= got_now
            if (gives_up and rung and rungs and buffer < 10
                    and bits > got_now * 10 * buffer):
                rung, bits = 0, RUNGS[0] * seconds   # take 360p
            clock += .1
            if start is not None:
                buffer -= .1
                if buffer < 0:
                    stalled += .1
                    buffer = 0
        speed = RUNGS[rung] * seconds / (clock - began)
        buffer += seconds
        got += seconds
        rungs.append(rung)
        start = clock if start is None else start
    jumps = sum(a != b for a, b in zip(rungs, rungs[1:]))
    return (start, stalled / FILM * 100, stalled > 0,
            mean(RUNGS[r] for r in rungs), jumps)


if __name__ == "__main__":
    print(f"{'':22}waits  films that  Mbit/s  changes")
    print(f"{'the player takes':22}  in %  stopped      seen  a film")
    for name, choose in (("always 1080p", always(3)),
                         ("always 360p", always(0)),
                         ("by speed", by_speed),
                         ("by buffer", by_buffer),
                         ("by both", by_both),
                         ("by both, gives up", by_both)):
        runs = [watch(choose, seed, gives_up="gives" in name)
                for seed in range(300)]
        _, stalled, stopped, rate, jumps = map(mean, zip(*runs))
        print(f"{name:22}{stalled:6.2f}{stopped:9.0%}{rate:12.2f}"
              f"{jumps:8.0f}")
    print("\nsegment  start, median  start, 95 of 100  waits in %")
    for seconds in (2, 4, 6, 10):
        runs = [watch(by_both, s, seconds, True) for s in range(300)]
        starts = sorted(r[0] for r in runs)
        print(f"{seconds:5} s{starts[150]:12.1f} s{starts[285]:16.1f}"
              f" s{mean(r[1] for r in runs):12.2f}")
```

```text
                      waits  films that  Mbit/s  changes
the player takes        in %  stopped      seen  a film
always 1080p           29.44      94%        3.07       1
always 360p             0.18      16%        0.65       0
by speed                0.34      39%        2.05      28
by buffer               1.01      57%        2.49      46
by both                 0.47      47%        2.36      28
by both, gives up       0.37      31%        2.35      27

segment  start, median  start, 95 of 100  waits in %
    2 s         0.5 s             2.5 s        0.15
    4 s         0.9 s             4.3 s        0.22
    6 s         1.2 s             6.4 s        0.37
   10 s         1.9 s             8.8 s        0.74
```

The networks are invented, and far worse than most. Compare the lines and not the values:

- **Always 1080p** stands still for 29% of the time. This is what a plain video file on a web page does.
- **Always 360p** hardly ever stops, and looks poor even on the best network. And it still stops for one film in six: some gaps are longer than any buffer.
- **By speed** takes the largest quality below 80% of what the last segment had. It is careful, and the last speed is a bad forecast when a tunnel comes.
- **By buffer** looks only at how much it has. It gives the best picture of the three, and is caught when a large segment meets a sudden gap.
- **By both** uses the buffer to decide how far to trust the speed.
- **Gives up** changes something else. A segment that will not arrive in time is dropped halfway, and asked for in 360p. Fewer films stop, 31% and not 47%, for the same picture.

The last line is the lesson. **The decision is not made only between two segments.** The most harmful moment is in the middle of one, when a large file is on its way and the network breaks.

In a famous experiment at Netflix, rules based on the buffer had [10 to 20% fewer stops](https://web.stanford.edu/class/cs244/papers/sigcomm2014-video.pdf) than the rule of that time, with a similar picture. Since then players mix both, as in our fifth line. You will not write this yourself: hls.js, Shaka Player and ExoPlayer have it. But you choose the qualities, the segment length and the size of the buffer, and these decide what any rule can reach.

### How long is a segment?

The second table of the program says: short segments are better. With 2 seconds the film starts in half a second, and stands still half as often. Why not 2, then? Because somebody pays for each file.

| Segment | Key frame every | Size at 720p | Requests, dollars a month |
|---|---|---|---|
| 2 s | 2 s | 100% | 273,750 |
| 4 s | 4 s | 94% | 136,875 |
| 6 s | 6 s | 92% | 91,250 |
| 10 s | 10 s | 93% | 54,750 |

Sizes from the same film, 36 seconds of it. A key frame is much larger than the others, but after four seconds there is not much left to gain, since scenes change anyway. The dollars are the price of the CDN for each request, from [the bill](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#what-it-costs), with one file for the pictures and one for the sound.

We take **6 seconds**. The start is fast enough, because every player begins with 360p: 6 seconds of it are half a megabyte. Inside a segment we set **a key frame every 2 seconds**, for people who jump to a place: the decoder then has at most two seconds to work through. Apple recommends [the same pair](https://streaminglearningcenter.com/articles/apple-makes-sweeping-changes-to-hls-encoding-recommendations.html). The table shows what this comfort costs, some 8% of the bytes. [Exercise 1](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#1-fewer-key-frames) comes back to it.

## Hard decision 2: how is a long film ready in minutes?

A film of four hours has 14,400 seconds. With 6.17 seconds of work for each, a machine with 8 cores needs **three hours**. And if it dies after two, everything starts again.

So cut it. A **part** is one minute, or 46 seconds of work for 8 cores. With 240 machines, all 240 parts of the longest film are ready after a minute. Each part contains exactly ten segments of each quality, so nothing has to be joined later. The playlist simply names the files of all parts in order.

An encoder does not need the whole original either. The file has an index with the place of every key frame. Object storage can send a piece of a file, from byte 60,000,000 on for example. So the encoder reads from the last key frame before its minute, throws away what comes before, and starts at the exact frame.

Now two questions decide if this works. Do the parts really fit together? And who notices the last one?

### Do the parts fit?

`cut.py` needs `ffmpeg` and `ffprobe` in your path. It makes a film of 64 seconds, cuts it into 4 parts that are encoded side by side, and puts the results one behind the other.

```python
import hashlib
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

LENGTH, PART, SEGMENT, FPS = 64, 16, 4, 24       # seconds; frames
here = Path(tempfile.mkdtemp())
SHAPE = ("frag_discont+negative_cts_offsets"  # time in each segment
         ":use_editlist=0")                   # and not in the header


def run(tool, *args):
    done = subprocess.run([tool, "-v", "error", *map(str, args)],
                          stdin=subprocess.DEVNULL,
                          cwd=here, capture_output=True, text=True)
    if done.returncode:
        raise SystemExit(done.stderr)
    return done.stdout


def video(folder, start, length):
    """Encode one part. Knows nothing about the others."""
    (here / folder).mkdir()
    run("ffmpeg", "-ss", start, "-t", length, "-i", "film.mp4",
        "-an", "-c:v", "libx264", "-preset", "veryfast", "-bf", 0,
        "-g", SEGMENT * FPS, "-sc_threshold", 0,
        "-output_ts_offset", start, "-f", "hls", "-hls_time", SEGMENT,
        "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4",
        "-hls_segment_options", "movflags=+" + SHAPE,
        "-hls_fmp4_init_filename", "init.mp4",
        "-start_number", start // SEGMENT,
        "-hls_segment_filename", f"{folder}/%04d.m4s",
        f"{folder}/list.m3u8")


def sound(first, last, extra=0):
    """AAC blocks first to last. Each has 1,024 samples."""
    begin = max(0, first - extra)
    cut = (f"atrim=start_sample={begin * 1024}"
           f":end_sample={(last + extra) * 1024},asetpts=N/SR/TB")
    name = f"{first}-{last}-{extra}.aac"
    run("ffmpeg", "-i", "film.mp4", "-vn", "-af", cut,
        "-c:a", "aac", "-f", "adts", name)
    data, blocks = (here / name).read_bytes(), []
    while data:                                  # length: 13 bits
        size = (data[3] & 3) << 11 | data[4] << 3 | data[5] >> 5
        blocks.append(data[:size])
        data = data[size:]
    if extra:                              # throw the edges away
        return blocks[first - begin:][:last - first]
    return blocks


def times(file):
    lines = run("ffprobe", "-select_streams", "v", "-show_entries",
                "packet=pts_time", "-of", "csv=p=0", file).split()
    return sorted(float(line.strip(",")) for line in lines)


run("ffmpeg", "-f", "lavfi", "-i", f"testsrc2=s=640x360:r={FPS}",
    "-f", "lavfi", "-i", "sine=440:r=48000", "-t", LENGTH,
    "-c:v", "libx264", "-preset", "veryfast", "-g", 250,
    "-c:a", "aac", "film.mp4")
starts = range(0, LENGTH, PART)
with ThreadPoolExecutor(4) as pool:              # four machines
    list(pool.map(lambda s: video(f"part{s}", s, PART), starts))

headers = {hashlib.sha256((here / f"part{s}/init.mp4").read_bytes())
           .hexdigest() for s in starts}
pieces = sorted(here.glob("part*/*.m4s"), key=lambda p: p.name)
joined = here / "joined.mp4"
joined.write_bytes((here / "part0/init.mp4").read_bytes()
                   + b"".join(p.read_bytes() for p in pieces))
seen = times(joined)
steps = [b - a for a, b in zip(seen, seen[1:])]
print(f"video in {len(starts)} parts: {len(pieces)} segments,"
      f" {len(headers)} header, {len(seen)} frames")
print(f"  from {seen[0]:.3f} s to {seen[-1]:.3f} s, steps of"
      f" {min(steps) * 1000:.1f} to {max(steps) * 1000:.1f} ms")

blocks = LENGTH * 48000 // 1024
each = blocks // len(starts)
cuts = [(i * each, (i + 1) * each) for i in range(len(starts))]
for name, extra, wanted in (("in one piece", 0, [(0, blocks)]),
                            ("in 4 parts", 0, cuts),
                            ("in 4 parts, overlapping", 4, cuts)):
    n = sum(len(sound(a, b, extra)) for a, b in wanted)
    print(f"sound {name:24}{n} blocks, {n * 1024 / 48000:.3f} s")
```

```text
video in 4 parts: 16 segments, 1 header, 1536 frames
  from 0.000 s to 63.958 s, steps of 41.7 to 41.7 ms
sound in one piece            3001 blocks, 64.021 s
sound in 4 parts              3004 blocks, 64.085 s
sound in 4 parts, overlapping 3000 blocks, 64.000 s
```

**The pictures fit.** 64 seconds with 24 frames are 1,536, none is missing or doubled, and the four parts even have the same header. Three settings make that true, and each is easy to forget:

1. **A key frame at every start of a segment.** `-g` sets the distance, and `-sc_threshold 0` stops the encoder from starting a new count at each cut in the film.
2. **Each part writes its own time.** The second part starts at 16.0 and not at 0. Without the line `SHAPE`, FFmpeg writes this offset into the header of each part. Then the headers differ, and a player that keeps the first one puts all parts at the beginning of the film.
3. **All parts are encoded with the same settings and the same version of the encoder.** During a release, some encoders are new and some old. So a build stores its version, and an encoder with another one leaves its parts alone.

**The sound does not fit.** AAC, the usual codec for sound, works in blocks of 1,024 samples, and each block needs its neighbour. So the encoder puts a block of silence in front of everything it makes. In one piece this happens once. In parts it happens at each join: 21 ms of silence, and everything after it is later. Cut a film of four hours into 240 parts, and at the end the lips move **5 seconds** before the voice.

The cure is to cut with an **overlap**. Each part of the sound begins four blocks early and ends four blocks late, and these are thrown away afterwards. Then the first block that we keep had a real neighbour, and the count is right. The parts must begin at whole blocks. One minute at 48,000 samples a second is 2,812.5 blocks. Ten minutes are 28,125. So **parts of the sound have ten minutes**. The encoder needs 25 seconds for them. In one piece, four hours would take ten minutes, longer than all the pictures.

For a jump to a place, the player uses the time written in the segments, so sound segments need not end exactly where picture segments do.

### Who notices the last part?

240 parts and 24 pieces of sound are ready at nearly the same time. After the last one, and only then, the playlists may be written. The obvious way: each encoder marks its part as done and counts what is left.

```sql
BEGIN;
UPDATE jobs SET done_at = now() WHERE job_id = $1;
SELECT count(*) FROM jobs WHERE build_id = $2 AND done_at IS NULL;
-- 0? Then I was the last: store the job "publish"
COMMIT;
```

Two sessions of PostgreSQL finish the last two parts at the same moment:

```text
A: UPDATE part 263          B: UPDATE part 264
A: count -> 1 left          B: count -> 1 left
A: COMMIT                   B: COMMIT
```

Each sees its own change, and not that of the other, because the other is not committed yet. Both go home. **All 264 parts are done, and the film never appears.** No error, no log line, and it happens most often to long films with many encoders at work.

A **counter** in one row cannot do that:

```sql
UPDATE builds SET parts_left = parts_left - 1
WHERE build_id = $2 RETURNING parts_left;
```

The second session has to wait for the row until the first has committed, and then it reads the new value. Run with the same two sessions, A gets 1, and B waits and gets 0. Exactly one gets the 0. And since the job "publish" is stored in the same transaction as the 0, a crash after it loses nothing.

### An encoder dies, or is slow

A job is taken for five minutes. Whoever does not finish loses it to somebody else. This is a **lease**, [as in every scheduler](https://sanoy24.github.io/system-design-academy-site/schedulers-workflows/index.md). A dead encoder costs five minutes and one part. A **slow** one is worse: two encoders now work on the same part, and both will finish. Three rules make this harmless:

1. **Each attempt has a number, and a folder with this number**: `2-1` for part 2, attempt 1, and `2-2` for the next. So no attempt ever touches the files of another.
2. **A part is finished once.** The database accepts "done" only from the attempt that has the job. The counter moves once for each part, however many encoders report it.
3. **The playlist names the winner.** Whatever the loser writes is garbage that nobody finds, until the film is deleted.

Why not let both write the same names? The result would be nearly the same. "Nearly" is the trap: the CDN keeps a file for a year, because names never change their content. If a file is written again, some edges have the old bytes and some the new, and one wrong mix of a header and a segment is a green picture for one city.

## Grow the design, one problem at a time

Start with the least that works, find what breaks first, and add only what repairs it. New parts are outlined in amber.

### Stage 1: one file on one server

```mermaid
flowchart LR
  P[Browser] --> S[Web server<br/>with a disk]
```

Put `film.mp4` on a web server and `<video src="film.mp4">` on a page. A browser asks for pieces of the file with a `Range` header, so jumping works, too.

One detail decides if it starts at once. An MP4 file has an index, called `moov`, and many programs write it at the **end**, when they know everything. In Tears of Steel it is 0.6 MB behind 583 MB of pictures. The browser must first find it. `ffmpeg -i in.mp4 -c copy -movflags +faststart out.mp4` moves it to the front without encoding again.

For 20 training films inside a company this is the final design.

**What breaks first?** Ben's network. The file has one quality, and Ben has a tunnel.

### Stage 2: four qualities in segments

```mermaid
flowchart LR
  S[App<br/>server] --> D[("PostgreSQL<br/>videos, jobs")]:::new
  D --> E[Encoder]:::new
  E --> O[("Object<br/>storage")]:::new
```

1. The app sends the original straight to object storage. The app server stores a row and a job.
2. An **encoder** takes the job, reads the original, and makes segments in four qualities and the playlists.
3. The player reads the playlist and the segments from object storage.

A video of ten minutes takes 7.7 minutes on 8 cores. That is good enough for a while.

**What breaks next?** The bytes. At a thousand viewers, 2.3 Gbit/s leave one place, and somebody on the other side of the world waits a quarter of a second for each request.

### Stage 3: copies near the viewers

```mermaid
flowchart TB
  P[Player] --> C[CDN edge]:::new
  C --> H[Shield]:::new
  H --> O[(Object storage)]
  P --> S[App server]
```

A CDN keeps copies in hundreds of places. Our files are made for it: they are small, they never change, and everybody gets the same. So they are marked `Cache-Control: public, max-age=31536000, immutable`.

The **shield** is one more cache between all edges and the storage. Without it, each edge would fetch a new segment by itself. With it, [one request reaches the storage](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/origin-shield.html). We assume that 95 of 100 requests are answered without the storage. Popular films are far above that, and those with 40 plays far below.

**What breaks next?** Ana's film of four hours. It takes three hours, and behind it 200 short videos wait.

### Stage 4: parts

```mermaid
flowchart TB
  O[("Original")] --> A[Encoder<br/>part 1]:::new
  O --> B[Encoder<br/>part 2]:::new
  O --> C[Encoder<br/>part 240]:::new
  A --> D[("Counter:<br/>parts left")]:::new
  B --> D
  C --> D
  D -- "0 left" --> P[Publish]:::new
```

This is [the second hard decision](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#hard-decision-2-how-is-a-long-film-ready-in-minutes). It solves the time, the crash, and also **fairness**. A long film is now 240 small jobs, and they could still stand in front of everybody else. So each part gets a **place in the line**: the first 60 parts stand at the time of the upload, the next 60 a minute later, and so on. If encoders are free, all are taken at once. If there is a line, a short video that comes ten seconds later is done long before part 200.

**What breaks next?** The bill of the CDN.

### Stage 5: a second format, for some

AV1 sends 41% fewer bytes to the same people. But making it costs two and a half times as much work, and three of ten devices cannot play it, so H.264 must stay. Is it worth it? For which videos? `formats.py` compares the price of an hour of video in AV1, made once and kept a year, with what it saves in each hour watched. The prices are from [the bill](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#what-it-costs), and `mix` is our assumption of how much time is seen in each quality.

```python
from size import AV1, H264, LENGTH, SEEN, SOUND, UPLOADS

CORE, SEND, STORE = .31904 / 8, .02, .021   # hour; GB; GB, month
G, KNOW_IT = 2**30, .7                        # 70% can play AV1
WORK = 15.6                                   # core-seconds a second

mix = (.05, .10, .30, .55)                    # time seen, by quality
gb = 3600 / 8 * 1e6 / G                       # an hour at 1 Mbit/s
h264 = sum(m * r for m, r in zip(mix, H264)) + SOUND
av1 = sum(m * r for m, r in zip(mix, AV1)) + SOUND
make = WORK * CORE + sum(AV1) * gb * STORE * 12
save = (h264 - av1) * gb * SEND * KNOW_IT

if __name__ == "__main__":
    print(f"seen on average: H.264 {h264:.2f}, AV1 {av1:.2f} Mbit/s")
    print(f"an hour in AV1, made and kept a year: {make:.2f} dollars")
    print(f"saved for each hour watched: {save:.4f} dollars")
    even = make / save
    print(f"worth it from {even:.0f} full plays on\n")

    # few videos have most of the plays
    plays = [(r + 20) ** -1.2 for r in range(UPLOADS)]
    scale = 300 * UPLOADS / sum(plays)
    plays = [p * scale for p in plays]
    hours = UPLOADS * LENGTH / 60
    print("make AV1      share of  share of the  dollars a day")
    print("after plays     videos  time watched  saved, net")
    for start in (0, 20, 60, 200, 600, 2000, 10_000):
        yes = [p for p in plays if p >= start]
        late = sum(p - start for p in yes)
        net = (late * save - len(yes) * make) * LENGTH / 60
        print(f"{start:11}{len(yes) / UPLOADS:11.1%}"
              f"{late / sum(plays):14.0%}{net:12,.0f}")
    best = [p for p in plays if p >= even]
    net = (sum(best) * save - len(best) * make) * LENGTH / 60
    print(f"if we knew the future {net:12,.0f}")
```

```text
seen on average: H.264 2.31, AV1 1.36 Mbit/s
an hour in AV1, made and kept a year: 0.98 dollars
saved for each hour watched: 0.0056 dollars
worth it from 175 full plays on

make AV1      share of  share of the  dollars a day
after plays     videos  time watched  saved, net
          0     100.0%          100%       5,829
         20      82.0%           93%       6,390
         60      32.8%           87%       9,497
        200      12.0%           78%       9,975
        600       4.8%           69%       9,217
       2000       1.7%           56%       7,691
      10000       0.4%           35%       4,895
if we knew the future       11,105
```

- **AV1 pays from 175 full plays on.** The length of the video does not matter: a video twice as long costs twice as much to make, and saves twice as much in each play.
- **For all videos** it would save $5,800 a day. **After 200 plays** it saves $10,000, with an eighth of the work, although we wait and send the first 200 plays in the larger format.
- **Nobody knows the future**, and that costs only $1,100 a day. This is an old and useful result: wait until you have lost as much as the better thing costs, then buy it. You are never worse than twice the best possible cost.

So every video gets H.264 at once. When the counted seconds reach 200 times the length, a build in AV1 starts, an hour further back in the line. At night, when few people upload, the encoders have time for it.

A guess can save more. If an account's last ten videos had 50,000 plays each, start at once. Facebook [predicts the watch time](https://engineering.fb.com/2021/04/05/video-engineering/how-facebook-encodes-your-videos/) of each video and divides the benefit by the cost, and that order is its line of jobs.

**What breaks next?** Nothing. But we do not know what people see.

### Stage 6: the players report

```mermaid
flowchart TB
  P[Player] -- "every 30 s" --> S[API server]
  S -- "one statement<br/>a second" --> D[("Positions")]:::new
  S -- "each 10 s" --> V[("Sums for<br/>each video")]:::new
```

All other systems in this part can look at their own servers to see if they work. Here our servers may be perfect while a whole city looks at a still picture, because the CDN of that city has a problem. **Only the player knows.** So each report carries three things: the place, for "continue on the television"; the seconds watched, for the views and for AV1; and the time it had to wait, for us.

## The finished design

Press **Step** to follow a film one hop at a time. The films on this map have three parts with two segments each, in two qualities. The buttons above the map act for Ana and Ben, the buttons in the parts stop them, and "What goes wrong" chooses an accident.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-video/*

Predict, then try. Press **Reset** before each one, and leave "What goes wrong" at **Nothing** unless the line says otherwise.

1. **Ana uploads a film**, **Ben watches**. Which quality has the first segment, and why? Who is asked for the second one?
2. Choose **An encoder is very slow**, **Ana uploads a film**. Which folder does the playlist name for part 2? What happens to the other?
3. **Ana uploads a film**, **Ben watches**, then **Stop** on API servers, on PostgreSQL and on Encoders. **Ben watches** again.
4. **Ana uploads a film**, **Ben watches**, **Ana deletes the newest film**, **Ben watches**.
5. **Ana uploads a film**, **Ben watches** twice, then **Stop** on Object storage. **Ben watches**. What works, and what does not?
6. Choose **Ben's network is slow**, **Ana uploads a film**, **Ben watches**. Then set it back to **Nothing**, and **Ben watches**.
7. **Ana uploads a film**, **200 people watch**, choose **H.264 only**, **Ben watches**.

<details><summary>What happens</summary>

1. 360p, because the buffer is empty and a small file arrives soonest. Then 1080p. The CDN is asked each time, and fetches each file from the storage once.
2. `2-2`. The slow encoder writes into `2-1`, and its report is refused, since the part is done. The files stay until the film is deleted.
3. The film runs to its end. The player has the list and the ticket. Only the report is lost, so the position is not saved.
4. The player asks for the next segment. The CDN has forgotten the film, and the storage has no such file: 404, "removed".
5. The film starts from the beginning, and all of it works: Ben asks for the same files as before, and the CDN has them. On a slow network the player would ask for segment 2 in 360p. Nobody has fetched that one, so the film would stop there. A new upload stops at once, because its pieces have no place to go.
6. All segments come in 360p, without a stop. Afterwards the player climbs to 1080p.
7. Ben gets H.264. The list has both formats, and the player takes one that the device knows.
</details>

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| API servers | Uploads, starts of plays, reports | Sums of a few seconds | 15 |
| PostgreSQL | Videos, jobs, positions | **The truth about each video** | 1 primary, 2 replicas |
| Encoders | A part each: 46 s on 8 cores | Nothing | 270 on average, 800 at the peak |
| Object storage | Originals, segments, playlists | **The bytes** | A service |
| CDN with shield | Nearly every request of a viewer | Copies, can all be lost | A service, and a second one |

**Why 15 API servers?** 868 starts and 10,400 reports a second. We assume 1,500 for each server, [as in the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#stage-2-several-app-servers). That needs 8. With 15 in three zones, one zone can be lost and 10 are left.

**Why one database?** 50,000 videos a day have some 650,000 jobs, 8 a second. The reports are the most work: 10,400 rows a second, in groups. The laptop writes [69,000](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#one-statement-for-a-thousand-reports).

**Why is the number of encoders not fixed?** They hold nothing, and the work waits in a line. A program counts the jobs that are due and starts or stops machines. This is the ideal case for machines that a provider sells cheaply and [takes back with two minutes' notice](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-instance-termination-notices.html): a part in H.264 takes less than one.

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    a1[5 API, primary,<br/>encoders]
  end
  subgraph B[Zone B]
    b1[5 API, replica,<br/>encoders]
  end
  subgraph C[Zone C]
    c1[5 API, replica,<br/>encoders]
  end
  A ~~~ B
  B ~~~ C
  C ~~~ S[("Object storage, in all three")]
  S --> D[CDN, everywhere else]
```

If a zone is lost:

- **Every film that runs goes on.** It needs the CDN, and the storage has its files in several zones.
- **10 API servers** carry 15,000 requests a second, and the peak has 11,300.
- **A third of the encoders** is gone, and their parts are due again after five minutes. New ones start in the other zones.
- **If it was the zone of the primary**, a replica takes over, usually within a minute. Until then no new play starts for those whose film is not in the memory of an API server. No upload is lost, since each commit was in two zones.

## Follow each request

### Uploading and encoding

```mermaid
sequenceDiagram
  participant A as Ana's app
  participant S as API server
  participant D as Database
  participant O as Object storage
  A->>S: POST, key
  S->>D: video row
  S-->>A: 201, addresses
  A->>O: 859 pieces
  A->>S: uploaded
  S->>O: put together
  S->>D: build + job "plan"
  S-->>A: 202
```

```mermaid
sequenceDiagram
  participant E as Encoder
  participant D as Database
  participant O as Object storage
  E->>D: take "plan"
  E->>O: read the index
  E->>D: planned: 264 jobs
  Note over E: many encoders,<br/>a job each
  E->>D: take part 7
  E->>O: read a minute
  E->>O: 44 files in 7-1
  E->>D: finished: 263 left
  Note over E: the one that gets 0<br/>stored "publish"
  E->>O: playlists
  E->>D: published
```

1. The app makes the key, keeps the file, and sends title and size. The row says that a video is coming.
2. The pieces go to object storage. The app writes down which have arrived, so an upload continues after a restart, or tomorrow.
3. At "uploaded", object storage puts the pieces together. Then `uploaded()` stores a build and one job in one transaction.
4. "Plan" reads the index of the file: length, frames a second, place of the key frames. A file that is no video fails here, before anybody works for an hour.
5. An encoder takes a part, reads its minute, and decodes it **once** for all four qualities. The slowest step at small sizes is decoding, so four separate jobs would cost more.
6. It writes 40 segments and 4 headers into its folder. When all of them are stored, it reports.
7. "Publish" writes the playlists, reads them again, and asks the storage if each file exists. Then the row gets the name of the list. **This is the moment at which the video exists.**

Stop anybody anywhere:

| It stops after | What is left | What happens next |
|---|---|---|
| Some pieces | An upload that is not complete | The app continues. If it never does, the storage removes the pieces after two days |
| Putting together, before the job | A whole original, no job | The app repeats "uploaded". The storage says that it is complete, and the job is stored |
| `planned()` | 264 jobs | Normal. A second "plan" finds its job done and does nothing |
| Half of the files of a part | Garbage in the folder `7-1` | After 5 minutes another encoder writes `7-2` |
| All files, before the report | The same | The same. One minute of film is made twice |
| The last report | The job "publish", from the same transaction | Somebody takes it |
| The playlists, before the row | Lists that nobody knows | "Publish" runs again and writes the same lists |

The time for the longest film, if encoders are free: plan 2 seconds, parts about a minute, sound half a minute beside them, publish 3 seconds. The brief allows ten minutes. The rest is for a line, or for one part that dies and has to wait for its lease.

### Watching

```mermaid
sequenceDiagram
  participant B as Ben's player
  participant S as API server
  participant C as CDN
  participant O as Storage
  B->>S: start a play
  S-->>B: list, ticket, place
  B->>C: playlists
  B->>C: 360p, segment 214
  C->>O: if it is missing
  O-->>C: file, for a year
  C-->>B: segment
  B->>C: 720p, segment 215
  B->>S: report, each 30 s
```

1. The API server looks up the video and Ben's last place, second 1,284. It keeps each video in memory for 5 seconds. So a video that starts a thousand times a second is one question every five seconds for each server.
2. The player reads the first playlist and those of two or three qualities. The list of a four-hour film has 2,400 lines with names. Compressed, that is some 10 KB.
3. Second 1,284 lies in segment 214, counted from 0. The player starts there in 360p, and goes up as soon as the first files have shown how fast the network is.
4. The edge checks the ticket, which needs a key and no question to us, and sends the file.
5. When the buffer has 30 seconds, the player waits. Otherwise people who leave after a minute would have paid for the whole film.

A start needs one round trip to us and three to the CDN, one after the other: list, list of the quality, segment. With 50 ms for each and 5 Mbit/s, the first picture is there after about one second.

### Deleting

`delete_video()` marks the row, empties the name of the list, and stores two jobs, one for now and one for tomorrow. The rest follows this order:

1. **New plays end at once**: the row has no list. Servers keep it for 5 seconds at most.
2. **Running plays end at their next report.** It gets a 404, and the player stops. That takes up to 30 seconds. A changed player could ignore this.
3. A worker deletes all files under `7301/`, and **then** tells the CDN to forget everything with this prefix. In the other order, an edge could fetch a file once more between the two steps, and keep it for a year.
4. The next day the second job does the same again. An encoder that was slow, or a request on its way, may have put a file back.

The promise of ten minutes rests on step 3 and is needed only for changed players, [as with photos](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#hard-decision-2-how-does-a-photo-disappear). If the purge fails, tickets still end after two hours, and none is renewed.

## Store the data

First the questions, then the tables:

| Question | At the peak | Answered by |
|---|---|---|
| Which list does video 7301 have? | 868 a second, less with memory | `videos`, by primary key |
| Where did Ben stop? | 868 a second | `positions`, by primary key |
| Reports | 10,400 a second, in groups | `positions` |
| The next job | 20 a second, more while people wait | `jobs_line` |
| How many parts are left? | 20 a second | `builds`, by primary key |
| Add up seconds and views | 1.5 a second for each busy video | `videos` |

### The tables

```sql
CREATE TABLE videos (
  video_id bigint PRIMARY KEY,
  owner_id bigint NOT NULL,
  key uuid NOT NULL,
  title text NOT NULL,
  bytes bigint NOT NULL,
  upload_id text,                        -- the open upload in storage
  length_ms bigint,                      -- known after "plan"
  master text,                          -- NULL: cannot be watched yet
  seconds bigint NOT NULL DEFAULT 0,     -- watched by all people
  views bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (owner_id, key)
);
CREATE TABLE builds (
  build_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  video_id bigint NOT NULL REFERENCES videos,
  codec text NOT NULL CHECK (codec IN ('h264', 'av1')),
  state text NOT NULL DEFAULT 'working'
    CHECK (state IN ('working', 'ready', 'failed')),
  parts_left int,
  UNIQUE (video_id, codec)
);
CREATE UNIQUE INDEX one_at_a_time ON builds (video_id)
  WHERE state = 'working';

CREATE TABLE jobs (
  job_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  video_id bigint NOT NULL,
  build_id bigint NOT NULL,
  kind text NOT NULL,                   -- plan, video, sound, publish
  part int NOT NULL DEFAULT 0,
  place timestamptz NOT NULL DEFAULT now(),  -- its place in the line
  due_at timestamptz NOT NULL DEFAULT now(),   -- not before this time
  attempt int NOT NULL DEFAULT 0,
  done_at timestamptz,
  UNIQUE (build_id, kind, part)
);
CREATE INDEX jobs_line ON jobs (place) WHERE done_at IS NULL;

CREATE TABLE erase_jobs (
  video_id bigint, turn int, due_at timestamptz NOT NULL,
  done_at timestamptz, PRIMARY KEY (video_id, turn)
);
CREATE TABLE positions (
  viewer_id bigint, video_id bigint,
  at_s int NOT NULL,                     -- where to continue
  play uuid NOT NULL,                    -- the running play
  counted boolean NOT NULL,              -- this play is a view
  beat_at timestamptz NOT NULL,
  PRIMARY KEY (viewer_id, video_id)
) WITH (fillfactor = 85);
```

A few rows, while a video of three minutes is being made:

```text
videos     7301 | Harbour | length_ms 180000 | master NULL
builds       88 | 7301 | h264 | working | parts_left 1
jobs   kind   part  attempt  done_at
       plan      0        1  10:00:04
       video     0        1  10:00:51
       video     1        2  NULL          <- first encoder died
       video     2        1  10:00:50
       sound     0        1  10:00:13
positions  viewer 42 | video 6999 | at_s 1284 | counted true
```

Two lines carry more than they show. **`UNIQUE (video_id, codec)`** makes "uploaded" harmless when it is repeated: the second call finds a build, and stores no second job. And **`one_at_a_time`** makes sure that AV1 is not published while H.264 still is, so two "publish" jobs never write the first playlist of one video at the same time.

### The functions

```sql
CREATE FUNCTION uploaded(v bigint) RETURNS void LANGUAGE sql
BEGIN ATOMIC
  WITH b AS (
    INSERT INTO builds (video_id, codec)
    SELECT video_id, 'h264' FROM videos
    WHERE video_id = v AND deleted_at IS NULL
    ON CONFLICT DO NOTHING RETURNING build_id)
  INSERT INTO jobs (video_id, build_id, kind)
  SELECT v, build_id, 'plan' FROM b;
END;

CREATE FUNCTION planned(j bigint, ms bigint) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE job jobs; n int;
BEGIN
  UPDATE jobs SET done_at = now()
  WHERE job_id = j AND done_at IS NULL RETURNING * INTO job;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO jobs (video_id, build_id, kind, part, place)
  SELECT job.video_id, job.build_id, 'video', p,
         job.place + p / 60 * interval '1 minute'
  FROM generate_series(0, (ms - 1) / 60000) p
  UNION ALL
  SELECT job.video_id, job.build_id, 'sound', p, job.place
  FROM generate_series(0, (ms - 1) / 600000) p
  WHERE (SELECT codec FROM builds
         WHERE build_id = job.build_id) = 'h264';
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE builds SET parts_left = n WHERE build_id = job.build_id;
  UPDATE videos SET length_ms = ms WHERE video_id = job.video_id;
END $$;

CREATE FUNCTION finished(j bigint, my_attempt int) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE job jobs; n int;
BEGIN
  UPDATE jobs SET done_at = now()
  WHERE job_id = j AND attempt = my_attempt AND done_at IS NULL
  RETURNING * INTO job;
  IF NOT FOUND THEN RETURN NULL; END IF;     -- somebody else has it
  UPDATE builds SET parts_left = parts_left - 1
  WHERE build_id = job.build_id RETURNING parts_left INTO n;
  IF n = 0 THEN
    INSERT INTO jobs (video_id, build_id, kind)
    VALUES (job.video_id, job.build_id, 'publish');
  END IF;
  RETURN n;
END $$;
```

```sql
CREATE FUNCTION published(j bigint, file text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE job jobs;
BEGIN
  UPDATE jobs SET done_at = now()
  WHERE job_id = j AND done_at IS NULL RETURNING * INTO job;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE builds SET state = 'ready' WHERE build_id = job.build_id;
  UPDATE videos SET master = file
  WHERE video_id = job.video_id AND deleted_at IS NULL;
END $$;

CREATE FUNCTION delete_video(v bigint, who bigint) RETURNS boolean
LANGUAGE sql BEGIN ATOMIC
  WITH gone AS (
    UPDATE videos SET deleted_at = now(), master = NULL
    WHERE video_id = v AND owner_id = who AND deleted_at IS NULL
    RETURNING video_id)
  INSERT INTO erase_jobs
  SELECT video_id, turn, now() + turn * interval '1 day'
  FROM gone, generate_series(0, 1) turn;
  SELECT deleted_at IS NOT NULL FROM videos
  WHERE video_id = v AND owner_id = who;
END;
```

An encoder takes its next job like this:

```sql
UPDATE jobs SET attempt = attempt + 1,
                due_at = now() + interval '5 minutes'
WHERE job_id = (
  SELECT job_id FROM jobs
  WHERE done_at IS NULL AND due_at <= now() AND attempt < 5
  ORDER BY place LIMIT 1 FOR UPDATE SKIP LOCKED)
RETURNING job_id, video_id, build_id, kind, part, attempt;
```

`SKIP LOCKED` steps over jobs that another encoder is just taking, so nobody waits. `due_at` is the end of the lease. `finished()` compares the number of the attempt, and does the three steps in one transaction: job done, counter down, and at 0 the job "publish".

Why has the function `published()` the condition `deleted_at IS NULL`? Because Ana can delete the video while its last part is made. Without it, the video would come back with a list to files that are gone.

### One statement for a thousand reports

An API server collects the reports of one second and writes them together:

```sql
INSERT INTO positions AS p
SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::int[],
                     $4::uuid[], $5::boolean[], $6::timestamptz[])
         AS b (viewer_id, video_id, at_s, play, counted, beat_at)
ORDER BY viewer_id, video_id
ON CONFLICT (viewer_id, video_id) DO UPDATE
SET at_s = excluded.at_s, play = excluded.play,
    counted = excluded.counted, beat_at = excluded.beat_at
WHERE p.beat_at < excluded.beat_at
RETURNING video_id, new.counted AND (old.counted IS NOT TRUE
                    OR old.play <> new.play) AS new_view;
```

- **`WHERE p.beat_at < excluded.beat_at`** ignores a report that comes late, and one that comes twice. Ben's position never jumps back.
- **`new_view`** is true exactly once for each play, in the report that passes 30 seconds. `old` and `new` in `RETURNING` exist [since PostgreSQL 18](https://www.postgresql.org/docs/18/release-18.html).
- **Two reports by the same person for the same video** in one group end in an error: "ON CONFLICT DO UPDATE command cannot affect row a second time". Then the whole group is refused, a thousand positions because of one. So the server keeps only the newest of each pair before it sends.
- **`ORDER BY`** makes all servers lock the rows in the same order. So they can wait for each other, but never in a circle.

On the laptop, 5 connections wrote 69 such groups a second, 69,000 rows, into a table of 2 million. All of these updates were **HOT**: PostgreSQL put the new version of the row on the same page and did not touch the index. That needs free space on each page, which is what `fillfactor = 85` keeps, and **no index on a column that changes**. An index on `beat_at` for the nightly cleaning would look harmless, and would add a second write to each of 10,400 reports a second.

Every ten seconds, each server adds its sums to the videos and looks at the same time if one has become popular:

```sql
WITH mine AS (
  SELECT v.video_id, d.seconds, d.views
  FROM unnest($1::bigint[], $2::bigint[], $3::bigint[])
       AS d (video_id, seconds, views)
  JOIN videos v USING (video_id)
  WHERE v.deleted_at IS NULL ORDER BY v.video_id FOR UPDATE OF v),
sums AS (
  UPDATE videos v SET seconds = v.seconds + m.seconds,
                      views = v.views + m.views
  FROM mine m WHERE v.video_id = m.video_id
  RETURNING v.video_id, v.seconds, v.length_ms),
better AS (
  INSERT INTO builds (video_id, codec)
  SELECT video_id, 'av1' FROM sums
  WHERE seconds * 1000 >= 200 * length_ms
  ON CONFLICT DO NOTHING RETURNING video_id, build_id)
INSERT INTO jobs (video_id, build_id, kind, place)
SELECT video_id, build_id, 'plan', now() + interval '1 hour'
FROM better;
```

The first step locks the videos in the order of their numbers. Without `ORDER BY ... FOR UPDATE`, eight sessions that added sums for 100 random videos of 200 locked each other out almost at once: one transaction in 8 seconds, in place of 445. If a server dies, up to 10 seconds of its sums are missing. We accepted that in the requirements. If views are paid for, they need [a log that is counted again](https://sanoy24.github.io/system-design-academy-site/stream-processing/index.md).

### Every key and its lifetime

| What | Where | Lifetime |
|---|---|---|
| `7301/original` | Object storage | 30 days in the normal class, then a cold one |
| `7301/h264/2-2/720p/0010.m4s` | Storage, CDN | Until the delete. The content never changes |
| `7301/h264/720p.m3u8` | Storage, CDN | The same: one build for each codec |
| `7301/h264+av1.m3u8` | Storage, CDN | The same. A new format gets a new name |
| The row of a video | Memory of an API server | 5 seconds |
| The ticket | The player's cookies | 2 hours |
| A position | `positions` | 90 days after the last report |

No key in this table is ever written twice with another content. That is why the CDN may keep everything for a year, and why nothing here has to be refreshed.

### The jobs in the background

```sql
-- every minute: a part that failed five times ends the build
UPDATE builds b SET state = 'failed'
WHERE state = 'working' AND EXISTS (
  SELECT FROM jobs j WHERE j.build_id = b.build_id
  AND j.done_at IS NULL AND j.attempt >= 5 AND j.due_at < now());

-- every hour: uploads that nobody finished
DELETE FROM videos v
WHERE created_at < now() - interval '2 days' AND length_ms IS NULL
  AND NOT EXISTS (SELECT FROM builds b WHERE b.video_id = v.video_id)
  AND deleted_at IS NULL;

-- every night: jobs of finished builds
DELETE FROM jobs j USING builds b
WHERE b.build_id = j.build_id AND b.state = 'ready'
  AND j.done_at < now() - interval '7 days';

-- all day, 10,000 viewers at a time: old positions
DELETE FROM positions
WHERE viewer_id >= $1 AND viewer_id < $1 + 10000
  AND beat_at < now() - interval '90 days';
```

Each of them can stop halfway and simply run again, since each asks for the state and not for a list that somebody made earlier. The first statement is the important one: a file that kills the encoder would otherwise kill one after the other for ever. After five attempts the build is "failed", the app says so, and a person looks at the file.

The one for old positions goes through the numbers of the viewers, 10,000 at a time, all day long. So it needs no index.

The erase worker deletes the files, then the rows in `jobs` and `builds`. The row in `videos` stays without its title, so that the number is never used again.

## Build it

The parts most often wrong are not the pictures. They are the reports, repeats and deletes around them. `line.py` runs the assembly line without any video: two films, workers that die or stay away for a long time, one film that is deleted at a random moment. After **each** step it looks at the films as a viewer would. Every `yield` is a place where a worker can die, or another can overtake it.

```python
import random

PARTS = 3
jobs, builds, videos, store = {}, {}, {}, {}


def upload(v):
    videos[v] = {"master": None, "deleted": False}
    jobs[v, "plan", 0] = [0, "open"]             # attempt, state


def take(job):
    """Also takes a job whose worker seems to be dead."""
    jobs[job][0] += 1
    return jobs[job][0]


def plan(v, attempt):
    yield                                        # read the index
    if (v, "plan", 0) in jobs and jobs[v, "plan", 0][1] == "open":
        jobs[v, "plan", 0][1] = "done"           # one transaction
        builds[v] = {"left": PARTS, "won": {}}
        for part in range(PARTS):
            jobs[v, "part", part] = [0, "open"]


def encode(v, part, attempt):
    name = f"{v}/{part}-{attempt}"               # a folder of its own
    for half in (0, 1):
        yield
        store[name, half] = f"made by attempt {attempt}"
    yield
    job = jobs.get((v, "part", part))            # one transaction
    if job and job[1] == "open" and job[0] == attempt:
        job[1] = "done"
        builds[v]["won"][part] = name
        builds[v]["left"] -= 1
        if builds[v]["left"] == 0:
            jobs[v, "publish", 0] = [0, "open"]


def publish(v, attempt):
    if v not in builds:
        return
    list_ = [(builds[v]["won"].get(p), half)
             for p in range(PARTS) for half in (0, 1)]
    yield
    store[f"{v}/master", 0] = list_              # first the file
    yield
    if (v, "publish", 0) in jobs:                # then the row
        jobs[v, "publish", 0][1] = "done"
        if not videos[v]["deleted"]:
            videos[v]["master"] = f"{v}/master"


def delete(v):                                   # one transaction
    videos[v].update(deleted=True, master=None)
    jobs[v, "erase", 0] = [0, "open"]
    jobs[v, "erase", 1] = [0, "later"]           # due after a day


def erase(v, turn, attempt):
    for job in [j for j in jobs if j[0] == v and j[1] != "erase"]:
        del jobs[job]                            # one transaction
    builds.pop(v, None)
    yield
    for name in [n for n in store if n[0].startswith(f"{v}/")]:
        del store[name]
    yield
    jobs[v, "erase", turn][1] = "done"


def start(job):
    v, kind, n = job
    attempt = take(job)
    return (plan(v, attempt) if kind == "plan" else
            encode(v, n, attempt) if kind == "part" else
            publish(v, attempt) if kind == "publish" else
            erase(v, n, attempt))


def check(cached):
    """What a viewer finds at this moment. Returns what is wrong."""
    for v, video in videos.items():
        if not video["master"]:
            continue
        for name in store.get((video["master"], 0), [("no", 0)]):
            if name not in store:
                return "a file is missing"
            if cached.setdefault(name, store[name]) != store[name]:
                return "a file has changed"


def world(seed):
    r = random.Random(seed)
    for table in (jobs, builds, videos, store):
        table.clear()
    running, cached = [], {}
    for v in (1, 2):
        upload(v)
    for _ in range(150):
        open_ = [j for j in jobs if jobs[j][1] == "open"]
        what = r.random()
        if what < .25 and open_:
            running.append(start(r.choice(open_)))
        elif what < .26 and not videos[1]["deleted"]:
            delete(1)
        elif running:
            story = r.choice(running)
            if r.random() < .04 or next(story, "end") == "end":
                running.remove(story)            # finished, or died
        if wrong := check(cached):
            return wrong
    for later in (False, True):
        for story in running if later else ():
            list(story)                          # slow ones end, too
        for job in jobs:
            if later and jobs[job][1] == "later":
                jobs[job][1] = "open"            # the next day
        while open_ := [j for j in jobs if jobs[j][1] == "open"]:
            list(start(open_[0]))
        if wrong := check(cached):
            return wrong
    if any(not v["deleted"] and not v["master"]
           for v in videos.values()):
        return "never ready"
    if videos[1]["deleted"] and any(n[0][0] == "1" for n in store):
        return "files of a deleted video"


if __name__ == "__main__":
    ends = [world(seed) for seed in range(20_000)]
    print(f"{len(ends):,} histories, {sum(map(bool, ends))} wrong")
    for wrong in sorted({e for e in ends if e}):
        print(f"  {wrong}: {ends.count(wrong)}")
```

```text
20,000 histories, 0 wrong
```

It takes some 12 seconds. The parts to read closely:

1. **`encode`** writes into a folder with the number of its attempt, and reports last.
2. **The transaction in `encode`** has no `yield` inside: job done, counter down, and "publish" at 0 happen together or not at all.
3. **`publish`** writes the file first and the row second, and looks if the film was deleted meanwhile.
4. **`check`** remembers what each file contained when somebody first saw it, as a CDN does. "A file has changed" means that some viewers would get a mix.
5. **The end of `world`** lets all slow workers finish after the first erase, as they would in the worst case, before the second erase runs.

**Does this test find anything?** Break the program in one place at a time:

| What we broke | Wrong histories of 20,000 |
|---|---|
| All attempts write into the same folder | 12,763: a file has changed |
| The row before the playlist | 9,301: a file is missing |
| The report is accepted without any check | 5,924: a file is missing |
| Only one erase | 3,735: files of a deleted video |
| "Publish" ignores a delete | 1,186: a file is missing |
| "Plan" may run twice | 2: a file is missing |
| Only the state is checked, not the attempt | 0 |

The last line is no mistake of the test. If a part is finished once and the playlist names the winner, it does not matter **who** wins. A slow encoder that is ready before the second one may well win. The number in `finished()` is a second lock on the same door. We keep it, because it costs nothing and somebody will change the first one some day.

And the line before it: 2 of 20,000. No demonstration will ever show you that.

## What it costs

`cost.py` uses the list prices of Amazon in Virginia, from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html), read on 28 December 2026: storage as published on 14 December, CloudFront on 18 December, machines on 24 December. All viewers count as if they were in the United States or Europe. An encoder costs $0.319 an hour with 8 cores. The numbers for AV1 are the line "200" of the table above: it is sent for 55% of the time (78% of it after the 200 plays, on 70% of the devices), and 12% of the videos have it.

```python
from formats import CORE, G, SOUND, WORK, av1, h264
from size import AV1, CORES, H264, LENGTH, MINUTES, ORIGINAL
from size import PEOPLE, UPLOADS

HOURS, DAYS = 730, 730 / 24
EDGE = [(10_240, .085), (51_200, .08), (153_600, .06),
        (512_000, .04), (1_048_576, .03), (5_242_880, .025),
        (float("inf"), .02)]


def tiers(amount, steps):
    total, start = 0, 0
    for end, price in steps:
        total += max(0, min(amount, end) - start) * price
        start = end
    return total


watched = PEOPLE * MINUTES / 60 * DAYS           # hours a month
new = UPLOADS * LENGTH / 60 * DAYS               # hours a month
gb = 3600 / 8 * 1e6 / G                          # an hour, 1 Mbit/s


def bill(share, videos, segment=6):
    """share of the time sent in AV1, videos that have it"""
    rate = h264 + share * (av1 - h264)
    asked = watched * 3600 / segment * 2
    kept = 12 * new * gb * (sum(H264) + SOUND + videos * sum(AV1))
    return {
        "CDN, bytes": tiers(watched * rate * gb, EDGE),
        "CDN, requests": asked * 1e-6,
        "encoding": new * (CORES + videos * WORK) * CORE,
        "storage after a year, to watch": kept * .021,
        "  originals, 11 months of them cold":
            new * ORIGINAL * gb * (.022 + 11 * .004),
        "requests to storage, 5% of all": asked * .05 * .4e-6,
        "15 API servers, 3 databases":
            15 * .0725 * HOURS + 3 * (.478 * HOURS + 1000 * .115),
    }


if __name__ == "__main__":
    plain, both = bill(0, 0), bill(.55, .12)
    print(f"{'dollars a month':37}{'H.264':>10}{'and AV1':>11}")
    for name in plain:
        print(f"{name:37}{plain[name]:10,.0f}{both[name]:11,.0f}")
    a, b = sum(plain.values()), sum(both.values())
    print(f"{'together':37}{a:10,.0f}{b:11,.0f}")
    a, b = a / watched * 100, b / watched * 100
    print(f"{'for an hour watched, in cents':37}{a:10.2f}{b:11.2f}\n")
    for s in (2, 4, 6, 10):
        print(f"segments of {s:2} s: requests cost "
              f"{bill(0, 0, s)['CDN, requests']:8,.0f}")
```

```text
dollars a month                           H.264    and AV1
CDN, bytes                            1,515,926  1,180,795
CDN, requests                            91,250     91,250
encoding                                 62,369     81,292
storage after a year, to watch          158,958    169,945
  originals, 11 months of them cold      56,089     56,089
requests to storage, 5% of all            1,825      1,825
15 API servers, 3 databases               2,186      2,186
together                              1,888,604  1,583,382
for an hour watched, in cents              2.48       2.08

segments of  2 s: requests cost  273,750
segments of  4 s: requests cost  136,875
segments of  6 s: requests cost   91,250
segments of 10 s: requests cost   54,750
```

Not included: people, support, logs, backups, tax, and discounts. With a bill like this you do not pay list prices.

- **80% are the bytes of the CDN.** All servers, databases and encoders together are 3 to 5%. A team that spends a year on a faster API works on a tenth of a percent.
- **So everything that makes bytes smaller is worth a lot.** AV1 for an eighth of the videos saves $305,000 a month, after its own cost.
- **The price of requests is higher than that of encoding.** It depends only on the length of the segments: with 2 seconds it would be $274,000.
- **Storage grows for ever.** Each month brings 1.6 PB. After a year it is $215,000 a month, after three years about three times that. Originals are read again only when a new format comes, so they go to a cold class after a month.
- **An hour watched costs 2 cents.** Compare that with what an hour brings in, from advertising or a subscription, before you build anything.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to some hundred videos a day | A service that does all of it, or one encoder with FFmpeg, object storage and a CDN | Parts, AV1, own reports |
| **Growing**, thousands of videos a day | Parts, the counter, reports of the players | AV1 until the CDN costs more than an engineer |
| **Large**, our brief | All of it, and a second CDN | Machines of your own |

What must be right from the first day, because it is hard to change later: the original is kept, file names never change their content, all qualities are cut at the same times, and the player gets its hosts from the API and has none built in.

## Find the limits, then scale

**The first limit is money**, and it follows the hours watched. [At the size of YouTube](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#what-changes-at-the-size-of-youtube) that changes the design.

**The second is the line of jobs.** On Sunday evening everybody uploads. At the peak we need 800 machines, and a provider may not have them at that minute. Then the line grows. Make 360p and 720p first for every video, as a build of its own, and the others afterwards. That is 37% of the work, and people can watch.

**The third is one very long tail.** Half of the videos have fewer than 40 plays, together 4% of all. Yet they cost as much storage as the other half. Their 1080p version could go after a year without a play, and be made again from the original if somebody comes.

**The database is far from its limit**: 6 times the reports would fit on the laptop. Before that, split `positions` by viewer. Nothing joins it with anything.

## When parts fail

| What fails | What people notice | Why, and what we do |
|---|---|---|
| Ben's network, for 20 seconds | Nothing | The buffer has up to 30 s |
| Ben's network, slower for long | A softer picture | The player goes down, and up again later |
| One CDN edge | A short stop | Names lead to another edge |
| The whole CDN | A stop of some seconds, then it goes on | After two failed segments, the player takes the second host in `hosts` |
| Object storage | Popular films run, rare ones stop. Uploads wait | The CDN has what somebody watched before |
| API servers, all | No new play, no upload. **Running films go on** | List and ticket are in the player |
| Database, primary | The same, for a minute or so | A replica takes over. Videos in memory still start, from second 0 |
| One encoder | One video is five minutes later | The lease ends |
| All encoders | New videos stay "working" | Jobs wait. Watching is not affected |
| One bad file | This video fails | After five attempts it is set aside |
| The keys for tickets | Every film stops with 403 | The most dangerous line. See below |
| A zone | See [where the parts stand](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#where-the-parts-stand) | |

**A film that runs needs nothing from us for two hours.** An outage of the API that lasts 30 minutes stops hardly anybody, if tickets are renewed in their second hour. Those with less than 30 minutes left are the reason not to wait until the last minute.

**The key for the tickets** is the one small thing that can stop everybody at the same second. When it is changed, the CDN must accept the **old and the new one** for longer than a ticket lives. First add the new key at the CDN, wait until it is known at all edges, then sign with it, and remove the old one a day later. Try that every month, so that it is a habit when it is urgent.

**The second CDN is empty when it is needed.** Its first hour goes to the storage: 312,000 viewers ask for 104,000 files a second, and even with 80% found at the edges, 21,000 a second reach the shield. So 5% of all plays use the second one **every day**. Then it has the popular films, and you know that it works.

## Run it every day

The general part is in [the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day). This is special here:

**A new version of the encoder.** It can make files that are correct and look wrong, for one kind of phone or one kind of film. So a new version first encodes 200 test films: very dark ones, sport, a phone held upright, 25 and 59.94 frames a second, a film without sound. A program compares the VMAF score, the size and the number of frames with the old version. Then it gets 1% of the new videos for a day, and the reports of the players decide. A build stays with the version that began it.

**Make everything again**, because a mistake in a version was found, or a new format arrives. 3 million hours a year in AV1 are 47 million core hours, or $1.9 million. So nobody does this for all. Sort by the plays of the last month and stop where it no longer pays. Give these jobs a place far back in the line, so that Ana never waits for them.

**Change the qualities**, for example add 1440p. Old videos keep their list. A list names what it has, and a player takes what it finds. There is no day on which everything must be the same.

**Restore the database** to an earlier time. Videos published after it are "working" again or unknown, but their files exist. A program reads the names in the storage and compares: a build whose lists are complete is published again, without encoding. This is possible because the names contain everything: video, codec, part, attempt.

**Rights.** API servers may sign uploads for `original` only and cannot read files. Encoders may read originals and write under a video, and cannot delete. Only the erase worker may delete. Encoders have no way to the internet and no password of the database, since they [open files made by strangers](https://sanoy24.github.io/system-design-academy-site/design-video/index.md#security-and-abuse).

## Know that it works

| Measure | Normal | Wake somebody when |
|---|---|---|
| Plays that start within 2 s | 95% | Below 85% for 10 minutes |
| **Time spent waiting**, share of the time watched | 0.3% | Over 1% for 5 minutes, also for a single country, CDN or type of device |
| Plays that end with an error | 0.2% | Over 1% for 5 minutes |
| Starts answered with 200 | Over 99.95% | Below 99.5% for 5 minutes |
| **A test film**, uploaded every 5 minutes and watched to the end | Ready after 1 minute | Not ready after 10, twice |
| Oldest job in line, H.264 | Seconds | Over 5 minutes |
| **Builds with `parts_left` 0 and no list**, older than 10 minutes | **0** | At the first one, in working hours |
| Found at the edge or shield | 95% | Below 85%: something has made names that differ |

These values are examples. Take your own from a normal week.

**An average over everybody hides the one that suffers.** If a CDN fails in one country with 2% of the viewers, and they wait for half of their time, the total goes from 0.3% to 1.3%. If it is one internet provider with 0.2%, the total goes to 0.4%, which looks like any other evening. So look at the groups: country, provider, device, CDN, version of the app.

**A trap:** when things get very bad, the numbers can improve. People with a bad network give up and send no reports any more. So the number of running plays belongs beside every quality number. If waiting falls and plays fall too, nothing is better.

**What does 99.95% allow?** 22 minutes in a month without starts, or 375,000 of 750 million plays.

## Security and abuse

**Encoders open files from strangers.** A video file is a complicated thing, and programs that read them had many holes. So an encoder runs in a container without a network and without rights, gets one file, has a limit for memory and time, and is thrown away after a while. Set the kinds of input by name. A playlist is a valid input for FFmpeg, too, and could name `file:///etc/passwd` as its first segment. The option `-protocol_whitelist` and a fixed input format close that.

**A small file can be a large film.** 10 MB of black can last a hundred hours at 16,000 by 16,000 points. "Plan" checks length, size and frames a second before any part is stored.

**A ticket can be passed on.** Whoever has the cookie can watch for two hours. That is acceptable for free videos. For paid ones, bind it to a play, and count how many plays an account has at once: the reports show it.

**Somebody uses you as a free film store.** Limits for uploads each day, grown with the age of the account, and an alarm for a new video with a lot of traffic and no plays with reports.

**Views can be bought.** A program can send reports without watching. Count a play once, limit plays for each address and account, and compare with the CDN's own logs: a view without segments was none.

**Forbidden material.** Between "0 left" and "publish" there is a natural place: the build waits for one more job that compares the film with known fingerprints. It is one more part for the counter. When something is found later, `delete_video` with the reason "blocked" does the rest.

## Worked example: the last episode

A series ends tonight. The last episode is announced for 20:00. On a usual evening 312,000 people watch. Tonight a million more press "play" between 20:00 and 20:02.

| Part | Usual peak | Tonight | Has |
|---|---|---|---|
| Starts a second | 868 | 9,200 | 22,500 requests for all 15 API servers |
| Reports a second | 10,400 | 43,800 | |
| CDN | 0.72 Tbit/s | 3.0 Tbit/s | Ask before |
| Files from the storage | 5,200 a second | Hardly more | It is one film |
| Database, rows a second | 10,400 | 43,800 | 69,000 on the laptop |
| Encoders | 6,400 cores | The same | The film was ready yesterday |

**The API servers break first.** 53,000 requests a second meet 22,500. Not because of the film, which costs us two requests for each viewer in the first minutes, but because of the **reports**. Three measures, in this order:

1. **Ask for fewer reports.** Each answer to a start contains `report_every`. Tonight it says 120. Then the reports of the new viewers fall to 8,300 a second. The app has understood this field since the first day, so nothing has to be released.
2. **Spread the start.** The app gets the list for the episode from 19:30 on, with `"from": "20:00:00"`, and the first segments with it. At 20:00 it starts by itself without asking anybody.
3. **Fill the edges.** At 19:00, a program asks each region of the CDN for the first five minutes in all qualities.

With 120 seconds and half of the starts done before, there are 5,000 starts, 10,400 usual and 8,300 new reports: 23,700. It is still slightly too much. So start 15 more servers for the evening. They hold nothing, and cost $1.10 an hour together.

**What is no problem?** The film itself. A million people ask for the same 600 segments, in four qualities. Each edge fetches a file once, and while it is on its way, all others wait for the same answer. For a CDN, a film that everybody watches is easier than a million that one person each watches.

**What would have broken with another choice?** If each viewer had a playlist of their own with signed names, we would have made a million lists in two minutes. And if the player had to ask us for permission before each segment, the million would be 167,000 requests a second.

## Extend the design

### What if it is live?

A football match cannot be cut into parts that are made side by side: minute 60 does not exist yet. The picture arrives, and segments must leave at the same speed.

```mermaid
flowchart LR
  K[Camera] --> A[Encoder A]:::new
  K --> B[Encoder B]:::new
  A --> O[Origin<br/>with the list]:::new
  B --> O
```

`O` feeds the CDN as before. What changes:

- **One encoder, all the time.** It must be faster than real time for all qualities, and there is no second try. So **two** do the same work in two zones, with segments cut at the same clock times. The origin takes whichever comes first.
- **The playlist changes every segment.** It names the last minutes, and its lifetime at the CDN is about half a segment. It is the only file here that is read again and again. The segments stay as they were.
- **The delay is made of segments.** A player wants about three before it starts. With 6 seconds that is 18, plus encoding and transport: the neighbour with an antenna cheers half a minute earlier. Segments of 2 seconds bring it to about 8. **Low-latency HLS** sends pieces of a segment while it is still being made, and reaches two to five. Below a second you need another technique, [WebRTC](https://sanoy24.github.io/system-design-academy-site/realtime/index.md), which gives up the CDN's simple files.
- **The buffer is small**, so the player has less time to react, and stops are more frequent. Delay and stops are two ends of the same rope.

After the match, the segments are the first build of an ordinary video.

### What if people pay for the film?

A ticket decides who gets the files. It does not decide what happens to them. Film companies ask for **DRM**: the segments are encrypted, and the key is given only to a protected part of the device, which decodes the picture without letting the program see it. Browsers offer it through [Encrypted Media Extensions](https://www.w3.org/TR/encrypted-media-2/).

1. An encoder encrypts each segment. One encrypted file works for all common systems, if they agree on [the scheme](https://www.w3.org/TR/eme-stream-mp4/). So storage and CDN stay the same.
2. The player asks a **licence server** for the key. It checks the subscription, the country and the number of devices, and answers with rules: until when, up to which quality, also without a network.
3. The licence server is now needed for each start. It belongs to the 99.95%.

It makes copying harder and does not end it. Somebody can always film a screen. A **watermark** at least tells who.

### What if it must be ready faster?

A clip of 20 seconds in a chat should be there at once. Two ideas, both used by Facebook in [its video system](https://www.cs.princeton.edu/~wlloyd/papers/sve-sosp17.pdf):

- **Begin before the end.** The app cuts the film at key frames and sends the pieces. Encoders work on the first while the last is still on its way. Then the waiting time is that of the last piece.
- **Shrink before sending.** On a slow network, the phone encodes the film smaller first.

In our design, "plan" would run after the first piece, and the number of parts would not be known. So the counter needs a second condition: 0 left **and** "all pieces have arrived", both in the same row, changed under the same lock.

### What changes at the size of YouTube?

YouTube says that [over 500 hours of video](https://blog.youtube/inside-youtube/new-era-video-infrastructure/) arrive each minute. That is 86 times our brief. Let 100 times as many people watch:

| | Our brief | About 100 times | What to do |
|---|---|---|---|
| Traffic at the peak | 0.72 Tbit/s | 72 Tbit/s | Own caches inside internet providers |
| Bytes at $0.02 a GB | $1.5 million a month | $150 million | The same |
| Cores for H.264 | 2,100 | 185,000 | Chips made for it |
| Originals a year | 11 PB | 940 PB | Cold storage, smaller originals |
| Reports a second | 10,400 | 1 million | A log, and sums by stream processing |

- **Your own CDN.** At this size it is cheaper to put your own servers **into the networks of the providers**. Google gives them [servers of its Global Cache](https://support.google.com/interconnect/answer/9058809), which answer 70 to 90% of what can be cached. The provider saves traffic to the outside, so both want it. Netflix does the same with [Open Connect](https://openconnect.netflix.com/en/), and because it knows its films, it [fills the servers when there is little traffic](https://openconnect.netflix.com/deploymentguide.pdf). YouTube cannot know what will be popular tomorrow, so its caches must learn it.
- **Your own chips.** Google built [one for video](https://research.google/pubs/warehouse-scale-video-acceleration-co-design-and-deployment-in-the-wild/), 20 to 33 times more efficient than its programs on ordinary processors. That moves the line of `formats.py`: if the work costs a twentieth, a better format pays for nearly every video. **A cheaper part changes a decision, not only the bill.**
- **Cells.** Videos are divided by number into groups with their own database, line and encoders. The next video of a user may be in another cell, and a broken cell stops a tenth.
- **Reports become a stream.** A million a second go into a [log](https://sanoy24.github.io/system-design-academy-site/kafka/index.md). One reader keeps the positions, one counts views, one looks for places where people wait.

What stays the same: segments, the player that chooses, names that never change, parts, and the counter that finds the last one.

## Other designs you will meet

**A service that does everything.** Upload, encoding, CDN and player for a price by the minute. Right for most products. Compare its price for an hour watched with our 2 cents, and keep your originals in your own storage, so that you can leave.

**A queue such as RabbitMQ or SQS in place of the table of jobs.** Drawn in most designs. It hands out work well. But "264 done, now publish" is not a question that a queue can answer, so there is a database with a counter anyway. Then a job in the queue and the row in the database can disagree. With 8 jobs a second the table alone is simpler.

**A workflow engine.** It describes "plan, then 264 parts, then publish" as one program and [remembers how far it is](https://sanoy24.github.io/system-design-academy-site/schedulers-workflows/index.md). A good choice as soon as there are more steps: subtitles, fingerprints, previews, a person who has to approve. The rule with the folder for each attempt remains, since an engine repeats steps, too.

**Make a quality only when somebody asks.** It fits photos, which take milliseconds. A segment of 6 seconds takes a second or more on several cores, so the first viewer would wait at every segment. It can be right for the long tail, one quality ready and the others on demand.

**One file for each quality in place of segments.** The playlist names ranges of bytes in one large file. There are fewer objects, and moving them to a cold class costs less. But parts made side by side must then be joined into one file.

**Files from person to person.** Viewers of the same film send segments to each other. It saves the CDN's bytes for a live event, and brings problems with networks, batteries and privacy.

## Questions a reviewer will ask

<details><summary>Why does the player start low, when most people have a fast network?</summary>

It does not know the network yet, and the first segment decides how long the screen is black. 6 seconds in 360p are half a megabyte, and in 1080p 2.3 MB. On 5 Mbit/s that is 0.8 seconds against 3.7. A player can do better if it remembers the speed of the last film on this network. Then it starts one step below it. Never start at the top.
</details>

<details><summary>What happens to people who watch while AV1 is published?</summary>

Nothing. Their player has the old list, `h264.m3u8`, and all its files still exist. The new list has another name, `h264+av1.m3u8`, and only new plays get it. This is why no file is ever overwritten: old and new can live side by side for as long as somebody needs the old one.
</details>

<details><summary>Could two encoders both see 0 left?</summary>

No. Each `UPDATE ... SET parts_left = parts_left - 1` locks the row of the build until its transaction ends, so the values come one after the other: 2, 1, 0. And a part can count only once, since `finished()` first closes the job and returns if that was done before. If somebody repeats a report, the counter does not move.
</details>

<details><summary>Why one minute for a part, and not six seconds?</summary>

Each part has a price besides the encoding: take the job, start the program, read from the key frame before, report. That is one or two seconds of work that produces nothing. With 46 seconds of work it is a few percent, with 5 seconds a third. Smaller parts would make a long film ready sooner, but it already is after a minute. Larger ones lose more when a machine is taken away, and the last part decides the time for all.
</details>

<details><summary>What if one part takes much longer than all others?</summary>

A minute full of confetti needs far more work than a face in front of a wall. The film waits for its slowest part. After most parts are done, the line can start the last ones a second time on other machines and take the first result. This is safe here, because attempts have their own folders and only one can win. It costs a little work and removes the longest waits.
</details>

<details><summary>Is the original really never touched again?</summary>

It is read when a new format is made, and for a repair. For most videos that never happens. You could delete originals after a year and make new formats from the 1080p version, with a small loss of quality. That would save about a quarter of the storage bill, since most originals lie in a cold class. It cannot be taken back, so it is a decision for the business, and people should know it if they think of you as their archive.
</details>

<details><summary>Can a viewer get a quality that the subscription does not include?</summary>

With one ticket for the whole folder, yes: the names of the files can be guessed from the list. If qualities are sold, the ticket must name them. Put each in a folder of its own at the front, such as `7301/uhd/`, and sign tickets for one or both. With DRM, use different keys, and the licence server gives out only those that were paid for.
</details>

<details><summary>Why are reports not sent to the CDN, which is always there?</summary>

It is possible, and some do it: the player asks for a tiny file with the report in its address, and the CDN writes a log line. The logs arrive minutes later. That is fine for statistics, and too late for "continue on the television". It is a good second way if the API is down.
</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| The player chooses the quality | The server chooses | It knows its buffer, and files stay equal for all | Never for films. Calls and games need the other way |
| Segments of 6 s | 2 s | A third of the requests | It is live |
| Parts of a minute | The whole film | A long film is ready in minutes, a crash costs one part | Films are all shorter than two minutes |
| A counter in one row | Count the open parts | Exactly one finds the 0 | Thousands of parts end each second in one build |
| A folder for each attempt | Write the same names | A file never changes | Never |
| AV1 after 200 plays | For all, or never | 12% of the videos have 86% of the plays | Encoding becomes 10 times cheaper |
| A ticket for two hours | Ask us for each file | Running films need none of our servers | Access must end within seconds |
| Lose some seconds of counts | Store each view | 10,000 rows a second less | Views are paid for |

And when is none of this needed? For a page with a few short clips, take one MP4 with 720p and the index at the front, behind a CDN. For courses with some hundred videos, take a service, or run one FFmpeg command for each video on your own computer and upload the result. You need this chapter when people upload faster than one machine can work.

## In real systems

**Netflix** showed in 2014 with experiments on [over half a million people each](https://web.stanford.edu/class/cs244/papers/sigcomm2014-video.pdf) that a player can choose the quality from its buffer alone, with 10 to 20% fewer stops. The speed of the network is needed mainly at the start, while the buffer is still empty.

**Facebook** first ran one long script for each video. Its successor, [SVE](https://www.cs.princeton.edu/~wlloyd/papers/sve-sosp17.pdf), cuts videos at key frames, in the app if possible, and works on them while the rest is still uploading. The time between the end of an upload and the moment it can be shared became 2.3 to 9.3 times shorter. Its system had tens of millions of uploads a day.

**Facebook** also decides [who gets a better format](https://engineering.fb.com/2021/04/05/video-engineering/how-facebook-encodes-your-videos/) by benefit divided by cost. About a third of the videos make up most of the time watched. All get a quick H.264 version first.

**Instagram** made two basic sets for each video, and [spent more than 80% of its computers](https://engineering.fb.com/2022/11/04/video-engineering/instagram-video-processing-encoding-reduction/) on them. Then it made one of them from the other, by repackaging and without encoding again. That needed 94% less work, and the free machines make better formats for what people really watch.

**YouTube** [cuts each video into chunks](https://saeed.github.io/CS8803_DNS_Spring2024/assets/vcu_asplos2021.pdf) that are encoded in parallel, and decodes each once for all sizes. Before its own chips, the format VP9 was made only for the most popular videos, after the upload. With them, it can be made at the time of upload.

## Common mistakes

**Counting what is left.** Two workers end together, each sees one open part, and the film never appears. Use one counter that is changed under a lock.

**Cutting the sound like the pictures.** Each join adds a block. Nobody hears it in a test of ten seconds. After four hours it is five seconds.

**The same file names for a second attempt.** A slow machine overwrites a file that the CDN already gave to half of the viewers.

**Key frames where the encoder likes them.** Then segment 7 of one quality begins at another moment than segment 7 of the next, and the picture jumps when the quality changes.

**Testing with one's own network.** In an office every rule is good. Slow the browser down to 1 Mbit/s and cut it off for ten seconds.

**A lifetime of a few minutes for segments.** They never change. Each request that goes back to the storage costs money and time for nothing.

**Encoding everything in the best format.** Half of the videos are played fewer than 40 times. The work for them is never earned back.

**Looking only at one's own servers.** They are green while a city waits. Ask the players.

**A second CDN that is only in the contract.** On the day it is needed, it is empty, and its settings are a year old.

## Exercises

### 1. Fewer key frames

We set a key frame every 2 seconds. With one every 6 seconds, the same quality needs about 8% fewer bytes. What is that worth a month, with the first column of `cost.py`? What gets worse, and how would you find out if anybody notices?

<details><summary>Solution</summary>

The pictures are 2.18 of 2.31 Mbit/s, so 8% of them are 0.17, or 7.5% of all bytes. Put the smaller rate into `bill()`: that is about $111,000 a month. Jumping gets worse: after a jump, the decoder has to work through up to 6 seconds of frames before it can show the right one. A television from ten years ago decodes little faster than it plays. A new phone needs a fraction of a second. Try it: 1% of new videos with the longer distance, and compare the time from a jump to the picture for each type of device. A mixed answer is possible, too: jump to the start of the segment, and not to the exact second.
</details>

### 2. Remove the overlap

In `cut.py`, set `extra` to 1 in place of 4 for the last line, and then change `[first - begin:]` to `[0:]`. Predict the number of blocks each time. Is the second version right?

<details><summary>Solution</summary>

Both print 3,000 blocks. The first is still right in length. One block before is the least that is needed, and a few more let the encoder settle. The second has the right number and the **wrong blocks**: each part begins with what belongs to its predecessor, so everything after the first part is 21 ms late, and a block is heard twice at each join. The program does not notice, because it only counts. A test that compares lengths proves nothing about the content. To find it, decode both versions and compare the samples around each join.
</details>

### 3. Lose the last part

In `line.py`, replace the counter by counting. Look **before** a `yield` if another part of this video is open. After it, mark the job as done, and store "publish" if none was open. How many histories end badly, and with which message?

<details><summary>Solution</summary>

Each encoder looks at the state before its own change and that of the others is visible, as two transactions do:

```python
    job = jobs.get((v, "part", part))
    others = [j for j in jobs if j[:2] == (v, "part")
              and j[2] != part and jobs[j][1] == "open"]
    yield
    if job and v in builds and job == [attempt, "open"]:
        job[1] = "done"
        builds[v]["won"][part] = name
        if not others:
            jobs[v, "publish", 0] = [0, "open"]
```

301 of 20,000, all with "never ready". All parts are made, no job is open, and nothing is broken that an alarm would see. In 98% of the histories it works, so a test by hand finds nothing. In real life the last parts end close together, because they started together, and it happens more often.
</details>

### 4. A new format for old films

A new format needs 30% fewer bytes than AV1, and six times its work. 40% of the devices can play it. From how many plays on is it worth making, for a video that has AV1? Use the numbers of `formats.py`.

<details><summary>Solution</summary>

The pictures in AV1 have 1.23 Mbit/s on average, and 30% less saves 0.37. An hour at 1 Mbit/s is 0.419 GB, so an hour watched saves 0.37 × 0.419 × $0.02 × 0.4 = $0.00124. The work is 6 × 15.6 = 93.6 core hours for an hour of video, or $3.73. Storage for a year adds 2.4 Mbit/s × 0.419 × $0.021 × 12 = $0.25. Together $3.98, so about **3,200 plays**. With the model of the program, about 1.2% of the videos get that far, and half of all the time watched comes after that point. The first plays are over by then, so make it for videos that still have plays coming, and not for those that had them.
</details>

### 5. Subtitles

Ana wants subtitles in ten languages, made by a program that listens to the film. It needs four minutes for an hour of sound, and it fails now and then. The video must not wait for it. What do you change in the tables, in the counter and in the playlists?

<details><summary>Solution</summary>

Subtitles are **not** a part for the counter, or a failure would hold back the film. They are a build of their own: `codec = 'subtitles'` (the `CHECK` must allow it), with a plan, one job for the text and one for each language, and its own `parts_left`. The rule `one_at_a_time` would now make AV1 wait for it. That is acceptable, or the index gets a column for the kind. "Publish" writes a new first playlist with the group of subtitles under a new name, `h264+subtitles.m3u8`, and changes the row. Plays that are running do not get them, new ones do. If it fails five times, this build is "failed", and the video stays as it is.
</details>

## Check your understanding

```quiz
? Ben's network becomes slow in the middle of a film. Which part of the system decides to send a smaller picture?
- The CDN edge, because it sees how fast its connection to Ben is :: The edge sends whatever file is asked for. It has no idea how much Ben's buffer holds.
- The API server, after the next report of the player :: Reports come every 30 seconds, and the film goes on even if no API server is alive.
+ The player, when it asks for the next segment :: Yes. It knows its buffer and the speed of the last files, and simply asks for another name.
- The encoder, which makes a smaller version at that moment :: All qualities were made before the film was published.
@ adaptive streaming

? Two encoders finish the last two parts at the same moment. Each marks its part as done and then counts the parts that are still open, in its own transaction. What happens?
% Debugging
- One of them gets an error and tries again :: They change different rows, so nothing collides and nobody is told.
+ Both count one open part, and nobody publishes :: Yes. Neither sees the change of the other before its commit. All parts are done, and the film never appears.
- Both count zero, and the film is published twice :: Each sees at most its own change, so each still sees the other part as open.
- The database lets them run one after the other :: Only if they change the same row. A counter in the build makes exactly that happen.
@ finding the last part

? A slow encoder loses its lease. A second one makes the part, and the film is published. Then the slow one finishes and writes its files. What do viewers see?
+ Nothing, because it writes into the folder of its own attempt :: Yes. The playlist names the folder of the winner, and no file in it is ever written again.
- For a while, a mix of old and new segments, depending on which edge of the CDN they use :: That would happen if both attempts used the same names.
- The film disappears until it is published again :: Its report is refused, since the part is done. The counter does not move.
- A better picture, since the slow encoder worked longer on it :: Slow means here that the machine was busy or broken. Both have the same settings.
@ attempts

? Why may one minute of pictures be encoded alone, but a minute of sound only with a few blocks more on both sides?
= Each part of the pictures begins with a key frame, which needs nothing before it, and frames can be counted exactly. A block of AAC sound needs its neighbours, so the encoder puts an extra block of silence at the start of everything that it makes. At each join this would add 21 ms, and after 240 joins the sound would be 5 seconds late. With an overlap, the first blocks are thrown away, and those that are kept had real neighbours.
! What does an AAC encoder put in front of the first block?
@ cutting

? All API servers and the database stop for 30 minutes. What happens to 300,000 running films?
% Scenario
- They stop when their buffers are empty, after about 30 seconds :: The next segments come from the CDN, which does not need our servers.
- They go on, but in the lowest quality :: The player chooses from its list, which it already has.
+ Nearly all go on. New films cannot start, and positions are not saved :: Yes. A running player needs only its list, its ticket and the CDN.
- They go on for those who watch popular films, and stop for all others :: The storage is still there, so the CDN can also fetch rare files.
@ failures

? A video has 10 minutes and was played 30 times in a year. Should it be made in AV1?
- Yes, since AV1 needs over 40% fewer bytes at the same quality :: True for each play. But 30 plays save far less than the work and the storage cost.
+ No, the saving of 30 plays does not pay for the work :: Yes. With our prices it pays from about 175 full plays on.
- Yes, because a short video costs little to make :: Both sides grow with the length, so the length does not matter.
- No, since most devices cannot play AV1 :: Seven of ten can, in our assumption. The number of plays is the reason.
@ formats

? A team wants a lower bill and proposes segments of 10 seconds in place of 6. What do they save, and what do they pay with?
= The CDN is paid for each request, so the requests fall from about $91,000 to $55,000 a month. The bytes stay the same. The price is a slower start and more waiting: a file is larger, so it takes longer until the first one is there, and the player can react to a tunnel only every 10 seconds. For live video the delay would grow as well.
! Which line of the bill depends on the number of files?
@ segment length

? "Publish" sets the row in the database first and writes the playlist after it. The program dies in between. What is the result?
- The film is not visible, and the job runs again :: The row was already changed, so the film is visible.
- Nothing, because both steps are in one transaction :: A file in object storage cannot be part of a database transaction.
+ People can start a film whose playlist does not exist :: Yes. Write the file first. If the program dies then, there is only a list that nobody knows.
- The CDN shows the playlist of an older build :: Lists have names of their own for each set of formats, and the first build has no older one.
@ order of writes

? The share of time that people wait falls from 0.4% to 0.2% within ten minutes. At the same time the number of running plays falls by a quarter. What is likely?
% Architecture analysis
- The CDN has added servers, and people finish their films sooner :: A film takes its time. A quarter less in ten minutes means that people left or could not start.
- The new version of the player is better :: A release does not remove a quarter of the viewers.
- The reports are late and will be corrected :: Late reports would make both numbers strange, but not better for those who are left.
+ Those with the worst connection have given up, and send no reports :: Yes. The average improves because the unhappy ones are missing. Look at both numbers together.
@ monitoring

? Your company has 300 training videos, and 2,000 employees who watch them. Which design do you propose?
% Design challenge
- The full design with fewer encoders, so that it can grow :: Each part must be run and watched. Nothing here will grow a thousand times.
+ One command for each video on one machine, with files in storage behind a CDN, or a finished service :: Yes. 300 videos are encoded once in a day or two. Only the access needs some thought.
- The originals on a web server, since the network of the company is fast :: People at home or on a train would have the problem from the start of this chapter.
- Parts and a counter, but no AV1 :: Parts solve a problem of time. With 300 videos nobody waits.
@ sizing
```

## Summary

- **Segments make a film into files** that never change and are equal for everybody. So a CDN can do nearly all the work, and running films need none of our servers.
- **The player chooses the quality**, for each segment, from its buffer and the speed of the last files. The best rule also gives up a file that will come too late.
- **Parts are encoded side by side.** Pictures fit if every part starts with a key frame and carries its own time. Sound needs an overlap, or it drifts.
- **A counter in one row finds the last part.** To count the open ones fails exactly when two end together.
- **Each attempt has its own folder**, and the playlist names the winner. So a slow encoder can do no harm.
- **Files first, then the list, then the row.** Nobody ever sees half a film. A delete goes the other way, and runs twice.
- **The bytes are 80% of the bill.** A better format pays for videos that are played often, and to wait until the plays have proven it costs little.
- **Only the players know what people see.** Look at waiting by country, provider and device, and always beside the number of plays.

In this chapter nothing moved but bytes. A film stands still in its storage until somebody wants it, and nothing in the world changes while Ben watches. Now let the things themselves move. 300,000 drivers send their place every four seconds, somebody at a street corner wants the nearest one, and two people must not get the same car. Most of what arrives is worthless a moment later, and some of it must never be lost. That is [ride sharing](https://sanoy24.github.io/system-design-academy-site/design-ride-sharing/index.md).

## Mastery checklist

```checklist
I can explain what a player looks at when it chooses the next segment, and why it starts with a small one
I can compare rules based on speed and on the buffer, and say what giving up a segment adds
I can name the settings that make parts of a film fit together, and explain why sound needs an overlap
I can show with two transactions why counting open parts loses the last one, and repair it with a counter
I can say what happens after a crash at any step between the upload and the published film
I can work out from how many plays on a better format pays for itself
I can say what 2, 6 and 10 seconds for a segment mean for the start, for waiting and for the bill
I can list what still works when the API, the database, the encoders, the storage or the CDN is down
I can explain what changes for live video, and why its delay is a multiple of the segment length
```
