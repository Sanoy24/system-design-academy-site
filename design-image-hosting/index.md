# Design: Image Hosting Platform

> Design image hosting for 2 million uploads a day: presigned uploads, sizes on demand, CDN lifetimes, deletion within an hour, safe decoding and real costs.

Source: https://sanoy24.github.io/system-design-academy-site/design-image-hosting/ (System Design Academy, CC BY-NC-SA 4.0). Updated 2026-12-28.

> [!KEY] The core trade-off
> Make every size in advance, and you pay for pictures nobody opens. Make them on demand, and the first visitor waits.

On a train, Mia takes a photo of the new kitchen and uploads it: 3 MB, over a poor connection. A minute later Sam opens the link on a phone, on the other side of the world, and wants to see a kitchen, not a grey box. A phone needs perhaps a fortieth of those 3 MB.

Two days later Mia looks again and sees the front-door key on the table, sharp enough to copy. Mia presses **Delete**.

What has to disappear now? The original. The smaller pictures made from it. Copies in the data centres of a delivery network on five continents. The copy in Sam's phone. And at this moment, one of our own machines may be busy making one more size of the photo, because somebody has just asked for it. It has not heard of the delete.

The [last design](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md) moved bytes without looking inside. This one must open them, compute with them, and spread copies as widely as it can. Then it must get them all back within an hour.

## What you will learn

By the end of this chapter you should be able to:

- Let uploads go straight to object storage, and still decide what is accepted.
- Choose which sizes and formats to make in advance and which on demand, with numbers for work, storage and waiting.
- Say what a visitor sees at every moment before the picture exists.
- Add up how long a deleted photo can live in caches, and prove with a small model which races remain.
- Open files from strangers safely: size bombs, broken files, and the place that is hidden in a photo.
- Show when storage becomes the largest line of the bill, and what that changes in the design.
- Tell people honestly which copies of a deleted photo are out of your hands.

You need [file storage and sync](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md) and [asynchronous work under overload](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md). [CDNs](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md) and [object storage](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md) come back too. When an older idea returns, this chapter says in a sentence what it is.

## Start with a photo lab

A photo lab keeps the negative in a drawer and makes prints from it. Small prints go into every order, because everybody wants them. An enlargement for the wall is made when a customer asks. Making all sizes of every picture would keep the lab busy with paper that ends in the bin.

The negative stays in the drawer. It never goes to a customer, because it is the only one.

If the customer wants a picture destroyed, the lab can burn the negative and the prints on its own shelves. Prints that were handed out are gone.

The comparison breaks in two places. A lab may take a day for an enlargement, and a visitor of a web page waits less than a second. And our copies carry something that paper does not have: **a time after which they may not be shown without asking us**. Most of the promise about deleting rests on that.

## Your turn first

Take 30 to 45 minutes with the problem before you read on. The three questions of the brief are the ones that divide good designs from weak ones.

*Try this design yourself first: https://sanoy24.github.io/system-design-academy-site/design/#image-hosting*

## Understand the problem

The request is: "Users upload photos and share them by link. Each photo is shown in several sizes, all over the world." The brief adds: 2 million uploads a day of 3 MB on average, 200 views for each upload, four sizes, and a deleted photo must disappear within an hour.

| Question | Answer we assume | What it changes |
|---|---|---|
| Who may see a photo? | Everybody who has the link | Caches may share copies between people |
| Do visitors get the original file? | No, only our smaller pictures | Nothing that strangers sent is ever served |
| May a photo be replaced under the same link? | No. A new photo gets a new link | A copy can be old, but never wrong |
| What does "disappear" mean? | None of **our** machines, nor the caches we steer, give it out after an hour | The lifetime of every copy |
| Which devices must work? | All current browsers, and old ones | One modern format and one that everything reads |
| Must the picture be ready at once? | The page yes, the picture within seconds | Work may happen after the answer |

**Functional requirements**: upload a photo, show it by link in four sizes, tell how far it is, delete it.

**Non-functional requirements:**

- **Pictures are available 99.95% of the time, uploads 99.9%.** An upload can be repeated by one patient person. A missing picture is missing for everybody.
- **A photo that we confirmed is never lost.** We can make every smaller picture again. Nobody can make the original again.
- **The first small picture is there within 5 seconds** after the upload has ended, on a normal day.
- **A deleted photo is gone within an hour**, also when a part of our system is broken at that moment. That last half sentence decides much.

Out of scope: albums, comments, search, recognising what is in a photo, editing. A feed that shows photos of friends is [another design](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md), and so is [video](https://sanoy24.github.io/system-design-academy-site/design-video/index.md).

### Words

| Word | Meaning here |
|---|---|
| **Original** | The bytes that were uploaded. Private, never served |
| **Size** | `thumb`, `small`, `medium`, `large`: 160, 480, 1,080 and 2,048 pixels on the long side. A smaller photo is never enlarged |
| **Variant** | One size in one format, `webp` or `jpg`. So at most 8 for a photo |
| **Maker** | A server that decodes the original and makes variants. The only part that opens strangers' bytes |
| **Image server** | The server that the CDN asks. Often called the **origin** |
| **Edge** | One location of the CDN, near the visitors |
| **Placeholder** | A blurred impression of the photo in about 30 bytes, sent with the page |

## Estimate the size

Two numbers follow from the brief at once, with a **peak** of three times the average:

- 2 million uploads a day are 23 a second, 70 at the peak. At 3 MB each, that is 6 TB a day, and **1.7 Gbit/s** at the peak.
- 400 million views a day are 4,630 a second, **13,900** at the peak.

Everything else depends on how large our own pictures are, and how long it takes to make one. Books disagree, so measure. `sizes.py` takes a folder of photos and makes every size in three formats: **JPEG**, which everything can read, **WebP**, which [about 97% of browsers](https://caniuse.com/webp) read, and the newer **AVIF**. It is the first of two programs here that need more than Python itself. Install the image library with `python -m pip install pillow`, and put some photos from your phone into a folder named `photos`.

The quality settings are those that Wolt, a delivery company, [found to look the same on its pictures](https://careers.wolt.com/en/blog/tech/enhancing-user-experience-with-advanced-image-formats): 85 for JPEG, 82 for WebP, 58 for AVIF. A number for quality means something different in each format, so comparing files with "80" in all three would be a mistake.

```python
import io
import sys
import time
from pathlib import Path
from PIL import Image, ImageOps

SIZES = {"thumb": 160, "small": 480, "medium": 1080, "large": 2048}
FORMATS = {"jpg": ("JPEG", {"quality": 85}),
           "webp": ("WEBP", {"quality": 82, "method": 2}),
           "avif": ("AVIF", {"quality": 58, "speed": 8})}
total = {}                                # name: [bytes, seconds]


def measure(name, work):
    """Runs work, which returns some bytes, and adds up."""
    start = time.perf_counter()
    data = work()
    entry = total.setdefault(name, [0, 0])
    entry[0] += len(data)
    entry[1] += time.perf_counter() - start


def encode(image, codec, options):
    out = io.BytesIO()
    image.save(out, codec, **options)
    return out.getvalue()


photos = sorted(Path(*sys.argv[1:] or ["photos"]).glob("*.jpg"))
if not photos:
    sys.exit("No .jpg files found. Put some into photos/ first.")
for path in photos:
    original = path.read_bytes()
    image = Image.open(io.BytesIO(original))
    measure("open", lambda: image.load() and original)
    image = ImageOps.exif_transpose(image).convert("RGB")
    for size, side in SIZES.items():
        small = image.copy()
        measure(size, lambda: small.thumbnail(
            (side, side), Image.Resampling.LANCZOS) or b"")
        for name, (codec, options) in FORMATS.items():
            measure((size, name),
                    lambda: encode(small, codec, options))
    for method in (0, 2, 4, 6):           # small is now the large one
        measure(method, lambda: encode(
            small, "WEBP", {"quality": 82, "method": method}))

n = len(photos)
kb = {name: entry[0] / n / 1000 for name, entry in total.items()}
ms = {name: entry[1] / n * 1000 for name, entry in total.items()}
print(f"{n} photos, averages. Original: {kb['open']:,.0f} KB, "
      f"decoded in {ms['open']:.0f} ms\n")
print(" " * 8 + "   KB as" + "".join(f"{f:>6}" for f in FORMATS)
      + "   ms: resize" + "".join(f"{f:>6}" for f in FORMATS))
for size in SIZES:
    print(f"{size:16}"
          + "".join(f"{kb[size, f]:6.0f}" for f in FORMATS)
          + f"{ms[size]:13.0f}"
          + "".join(f"{ms[size, f]:6.0f}" for f in FORMATS))
print("\nThe large webp again, with more or less effort:")
for method in (0, 2, 4, 6):
    print(f"  method {method}: {kb[method]:4.0f} KB in "
          f"{ms[method]:5.0f} ms")
```

One run with ten photos. The kilobytes are the same each time, and the milliseconds vary:

```text
10 photos, averages. Original: 3,022 KB, decoded in 96 ms

           KB as   jpg  webp  avif   ms: resize   jpg  webp  avif
thumb                7     6     5           16     1     8    17
small               49    39    23           34     1    18    55
medium             206   155    95          136     4    84   271
large              591   399   256          293    14   257   598

The large webp again, with more or less effort:
  method 0:  455 KB in   199 ms
  method 2:  399 KB in   233 ms
  method 4:  387 KB in   833 ms
  method 6:  369 KB in  1276 ms
```

<details><summary>Which photos, and which machine?</summary>

Ten photos from Wikimedia Commons, all given to the public domain (CC0), most of them from phones, 12 to 16 megapixels: "Ishigaki food 2", "My food platter", "Pizza with food waste", "Joshua Tree National Park Cultural Center, Twentynine Palms", "Possum Park Tree 20260517 Ta" and "Ia", "Winter Book Club at the Book Tree in the Park", "All Saints' Church tower, Calbourne, IW", "Socerb, bell tower of the St. Servulus church 03" and "St Olave's Church tower, Gatcombe". Their average of 3,022 KB is close to the brief.

The machine was a laptop with a Core Ultra 7 155U **on battery**, with Pillow 12.3. In five runs the times differed by a factor of two, so read them as "about 100 ms", not as "96". Your servers need their own measurement.
</details>

What the numbers say:

- **A thumb is 500 times smaller than the original**, a large one still 8 times. Serving originals would be the most expensive mistake in this chapter.
- **WebP saves 20 to 33% against JPEG** from `small` upwards. AVIF saves another 36 to 41%, and costs two to three times as long to make.
- **Effort has a poor exchange rate.** Method 4, the usual setting of the library, takes more than three times as long as method 2 and saves 3% of the bytes. For a picture that somebody is waiting for, take method 2.

Now the traffic. We assume that of 100 views, 40 want a thumb, 30 small, 22 medium and 8 large. The average is then 0.4 × 6 + 0.3 × 39 + 0.22 × 155 + 0.08 × 399, about **80 KB**. That makes 32 TB a day, or 9 Gbit/s at the peak. With originals it would be 1,200 TB a day.

So for each byte that comes in, five go out, and the work is neither the storing nor the sending alone. Three different things are large here, and they grow differently: **traffic** is steady, **computing** is steady, and **storage** grows by 6 TB every day for ever.

## Define the API

**1. Announce an upload.** The browser first computes the SHA-256 of the file, and makes up an `upload_id`.

```http
POST /v1/photos HTTP/1.1
Content-Type: application/json

{"upload_id": "0b1f7f0e-5d0c-4c39-9f0e-0d6f3f1b2a11",
 "bytes": 3012345, "type": "image/jpeg",
 "sha256": "n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg="}

HTTP/1.1 201 Created

{"id": "q7Rk2mXw9LsT4vNb",
 "upload": {"url": "https://photos.example-store.com/o/q7Rk...",
            "headers": {"x-amz-checksum-sha256": "n4bQgYhM..."}}}
```

The address in the answer is a **presigned URL**: whoever has it may store this one object for 15 minutes. The signature covers the length and the checksum, so [the store itself refuses other bytes](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#try-the-store).

**2. Send the bytes** with a `PUT` to that address. Our servers do not see them.

**3. Say that they are there.**

```http
POST /v1/photos/q7Rk2mXw9LsT4vNb/complete HTTP/1.1

HTTP/1.1 202 Accepted

{"state": "processing"}
```

**4. Ask for a photo.**

```http
GET /v1/photos/q7Rk2mXw9LsT4vNb HTTP/1.1

HTTP/1.1 200 OK
Cache-Control: public, max-age=30

{"id": "q7Rk2mXw9LsT4vNb", "state": "ready",
 "width": 3000, "height": 4000,
 "placeholder": "i4N8oZ2Xq6mk...",
 "urls": {"thumb": "/p/q7Rk2mXw9LsT4vNb/thumb",
          "small": "/p/q7Rk2mXw9LsT4vNb/small",
          "medium": "/p/q7Rk2mXw9LsT4vNb/medium",
          "large": "/p/q7Rk2mXw9LsT4vNb/large"}}
```

The page adds `.webp` or `.jpg`. The state is one of `waiting` (announced), `processing`, `ready`, `failed` and `deleted`. While it can still change by itself (`waiting`, `processing`), the answer is `no-store` in place of `max-age=30`.

**5. Delete it.** `DELETE /v1/photos/q7Rk2mXw9LsT4vNb` gives 204, also the second time.

**6. Get a picture**, through the CDN:

```http
GET /p/q7Rk2mXw9LsT4vNb/medium.webp HTTP/1.1

HTTP/1.1 200 OK
Content-Type: image/webp
Cache-Control: public, max-age=1800, stale-if-error=1200
ETag: W/"medium.webp"
X-Content-Type-Options: nosniff
```

| Status | When | What the caller should do |
|---|---|---|
| 200 on `POST` | This `upload_id` was used before | Go on with the same photo |
| 401 | Not signed in | Sign in |
| 404 | Unknown photo, somebody else's photo, or a size that does not exist | Stop |
| 409 `not_uploaded` | `complete`, but the object is missing | Send the bytes, then `complete` again |
| 410 | The photo was deleted | Show "deleted". Do not ask again |
| 413, 415 | Over 25 MB, or a type that we do not take | Choose another file |
| 429 | Too many uploads | Wait as long as `Retry-After` says |
| 503 | We cannot do it now | Try again later. The same `upload_id` makes it safe |

Four details matter.

**The id is the only lock.** It has 16 random characters from 64, as in [the paste service](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md), so nobody finds a photo by counting.

**Size and format are in the address.** The other way is one address, with the server choosing by the `Accept` header of the browser. Then each cache must keep the answers apart with `Vary: Accept`, and [not every CDN does that](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md#vary). An address for each variant works everywhere.

**There are exactly eight addresses.** Many services accept `?width=731&quality=64`. Then any visitor can order endless variants, and each one is computed, stored and paid for by you.

**A repeated `POST` gives the same photo.** The database has a unique key on owner and `upload_id`. The phone writes the `upload_id` down before the first try, so a tunnel in the middle of an upload costs a repetition and not a second photo.

### Who chooses the size?

The browser. It alone knows how wide the picture will be on this screen, and it chooses from a list:

```html
<picture>
  <source type="image/webp" sizes="(min-width: 700px) 640px, 100vw"
          srcset="/p/q7Rk2mXw9LsT4vNb/small.webp 360w,
                  /p/q7Rk2mXw9LsT4vNb/medium.webp 810w,
                  /p/q7Rk2mXw9LsT4vNb/large.webp 1536w">
  <img src="/p/q7Rk2mXw9LsT4vNb/medium.jpg" alt="A new kitchen"
       width="3000" height="4000" loading="lazy">
</picture>
```

1. `sizes` says how wide the picture will be: 640 pixels on a wide window, else the whole width.
2. `srcset` says how wide each file is. A phone that is 390 pixels wide with two dots for each of them needs 780, and takes `medium`.
3. A browser that cannot read WebP skips the `source` and takes the JPEG.
4. `width` and `height` give the shape, so the browser [keeps the space free](https://web.dev/articles/cls) and the text does not jump.

There is a trap in the second line. Our sizes count the **long** side, and `360w` means the **width**. Mia's photo stands upright, so `small` is 360 wide and not 480. A page that writes `480w` for every photo makes browsers choose a blurred file for each upright one. The page computes the widths from `width` and `height`, and leaves out sizes that are larger than the photo.

## Hard decision 1: which sizes are made when?

Eight variants for each photo, 2 million photos a day. There are three ways:

- **All at upload.** Every picture is ready when somebody asks. But who asks?
- **All on demand.** Only what somebody has asked for is made. The first visitor waits, every time.
- **A mix.** What nearly everybody will ask for is made ahead, the rest on demand.

The answer depends on how views are spread, and they are never spread evenly. Facebook's engineers saw a [long-tailed distribution](https://www.cs.cornell.edu/~qhuang/papers/sosp_fbanalysis.pdf) in 2013: a few photos get a large part of the views, and many photos get a few each. With "200 views on average", the typical photo gets five.

`when.py` follows 5,000 photos through their first year. Half of them get 5 views or fewer, and the average is 200. Most views come in the first days. It takes the sizes and times from above, and prices that are [explained below](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#what-it-costs). The distribution is an example: put in your own as soon as you have one.

```python
import random
from statistics import NormalDist

random.seed(6)
# What sizes.py measured: (KB, ms of one core) for each variant.
WEBP = {"thumb": (6, 26), "small": (39, 55),
        "medium": (155, 240), "large": (399, 510)}
JPG = {"thumb": (7, 17), "small": (49, 36),
       "medium": (206, 165), "large": (591, 280)}
OPEN = 90                                   # ms to open an original
SHARE = {"thumb": .40, "small": .30, "medium": .22, "large": .08}
AHEAD = {("thumb", "webp"), ("small", "webp")}
VARIANTS = {(s, f): t[s] for f, t in (("webp", WEBP), ("jpg", JPG))
            for s in SHARE}
WEIGHTS = [SHARE[s] * (.97 if f == "webp" else .03)
           for s, f in VARIANTS]

# Views of a photo in its first year: half have 5 or fewer, the
# average is 200. Ages: 65% on day one, 3% after three months.
PHOTOS = 5000
draw = NormalDist(1.6, 2.716)
views = [int(2.718 ** draw.inv_cdf((i + .5) / PHOTOS))
         for i in range(PHOTOS)]
scale = 200 * PHOTOS / sum(views)
views = [int(v * scale) if v > 50 else v for v in views]
never = sum(v == 0 for v in views) / PHOTOS
top = sum(sorted(views)[-PHOTOS // 100:]) / sum(views)
print(f"average {sum(views) / PHOTOS:.0f} views, {never:.0%} never "
      f"opened,\n1% of the photos have {top:.0%} of the views")


def follow(ahead, expires):
    """One year of all photos. Returns averages for one photo."""
    made = work = kb_days = waits = 0
    for n, requests in enumerate(REQUESTS):
        files = {v: (0, 365) for v in ahead}      # made, ends (days)
        ms = OPEN * bool(ahead) + sum(VARIANTS[v][1] for v in ahead)
        made += len(ahead)
        kb_days += 365 * sum(VARIANTS[v][0] for v in ahead)
        for day, v in requests:
            if v in files and day < files[v][1]:
                continue
            waits += 1
            made += 1
            ms += OPEN + VARIANTS[v][1]
            files[v] = (day, min(365, day + expires))
            kb_days += (files[v][1] - day) * VARIANTS[v][0]
        work += ms
    return (made / PHOTOS, work / PHOTOS, kb_days / PHOTOS / 365,
            waits / sum(views) * 1000)


REQUESTS = []
for v in views:
    ages = sorted((5 * ((1 - random.random()) ** (-1 / .6) - 1)) / 24
                  for _ in range(v))
    kinds = random.choices(list(VARIANTS), WEIGHTS, k=v)
    REQUESTS.append([(a, k) for a, k in zip(ages, kinds) if a < 365])

STORE = .021 * 12 * 1000 / 2**30            # dollars, 1 KB for a year
CORE = .0725 / 2 / 3600 / 1000              # dollars, 1 ms of a core
MAKE = 5e-6 + .4e-6                         # one PUT and one GET
print("\nfor each photo, in its   files  core  KB kept  waits in"
      "  dollars for\nfirst year               made    ms  on average"
      "  1,000    a million")
for name, ahead, days in [
        ("all eight at upload", set(VARIANTS), 9999),
        ("all on demand", set(), 9999),
        ("two ahead, rest kept", AHEAD, 9999),
        ("  rest for 180 days", AHEAD, 180),
        ("  rest for 90 days", AHEAD, 90),
        ("  rest for 30 days", AHEAD, 30),
        ("  rest for 7 days", AHEAD, 7)]:
    made, ms, kb, waits = follow(ahead, days)
    price = 1e6 * (kb * STORE + ms * CORE + made * MAKE)
    print(f"{name:24}{made:6.2f}{ms:6.0f}{kb:8.0f}{waits:9.1f}"
          f"{price:12,.0f}")

print("\nof 1,000 requests to the edges, these ask the image servers")
for minutes in (30, 24 * 60, 365 * 24 * 60):
    asks = 0
    for requests in REQUESTS:
        fresh = {}                          # variant: fresh until
        for day, v in requests:
            if day >= fresh.get(v, 0):
                asks += 1
                fresh[v] = day + minutes / 24 / 60
    print(f"  copies live {minutes:7,} minutes: "
          f"{asks / sum(views) * 1000:4.0f}")
```

```text
average 199 views, 28% never opened,
1% of the photos have 62% of the views

for each photo, in its   files  core  KB kept  waits in  dollars for
first year               made    ms  on average  1,000    a million
all eight at upload       8.00  1419    1452      0.0         398
all on demand             2.90   731     390     14.6         115
two ahead, rest kept      3.68   744     409      8.4         123
  rest for 180 days       3.82   794     235      9.1          84
  rest for 90 days        4.00   866     151     10.1          66
  rest for 30 days        4.48  1047      89     12.5          56
  rest for 7 days         5.67  1494      60     18.4          60

of 1,000 requests to the edges, these ask the image servers
  copies live      30 minutes:  286
  copies live   1,440 minutes:   79
  copies live 525,600 minutes:   15
```

Read the first table line by line.

**All at upload** makes 8 files for each photo, and 28% of the photos are never opened at all. It keeps 1.45 MB for each photo and costs $398 for a million photos in their first year. Two million arrive each day, so this is $290,000 for the photos of a year.

**All on demand** costs under a third. But 14.6 of 1,000 views wait, and they are the worst ones to pick: the first view of nearly every photo, by the friend to whom Mia has just sent the link.

**The mix** makes `thumb.webp` and `small.webp` after the upload, and the placeholder with them. That takes 170 ms of one core, for files of 45 KB together. The first friend sees a sharp small picture at once. `medium`, `large` and every JPEG wait for a request. Now 8.4 of 1,000 views wait, and those people look at the small one meanwhile.

### Who pays for pictures that nobody opens?

With the mix, nobody makes them. But a second question hides behind the first: the medium picture was opened on day one and never again. How long do we keep it? The last lines let variants **made on demand** end after some days. They are then made again if somebody asks.

There is a rule of thumb from renting and buying: **keep a thing for as long as keeping it costs as much as making it again.** Then you never pay more than about double of what somebody who knows the future would pay. For `medium.webp`:

- Making it again: one read and one write in object storage ($0.0000054), and 330 ms of a core ($0.0000033). Together $0.0000087.
- Keeping it for a month: $0.0000030.

That gives 87 days for `medium.webp`, and 45 for `large.webp`. For `small.webp` it is nine months, one more reason to simply keep it.

The table agrees. Between 30 and 180 days the cost is nearly flat: $56, $66 and $84, against $123 without an end. We take **90 days**. It costs $10 for a million photos more than 30 days, about $7,000 in a year, and a fifth fewer people wait. If your numbers say 30, take 30. What matters is that it is not "for ever".

The object store does this by itself, with a **lifecycle rule**: "delete objects under this prefix 90 days after they were created". Two things about it surprise people:

- **A rule selects by the start of the key**, or [by tags](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intro-lifecycle-filters.html), which cost money for each object. It cannot say "all that end in `large.jpg`". So the two kinds need different prefixes: `v/{id}/` for the variants that stay, `d/{id}/` for those made on demand. Decide this before the first photo. Renaming a billion objects later is copying a billion objects.
- **It counts from the making, not from the last use.** A photo that is still popular on day 90 loses its medium picture too. One visitor waits, and it is there for another 90 days.

### What does a visitor see meanwhile?

| Moment | What is on the screen |
|---|---|
| Mia has chosen the photo, nothing is sent yet | Mia sees it at once: the page shows the **local file** |
| Uploaded, `processing` | Visitors read "This photo is being prepared". A request for a picture gives 404 with `no-store` |
| `ready`, the picture is on its way | The **placeholder** in a box of the right shape |
| Medium is asked for the first time | The placeholder, for about half a second longer |
| Medium cannot be made now | `small`, stretched. The next request may get the real one |

A placeholder is small enough to travel inside the page data. Ours is a picture of 4 × 3 pixels, 36 bytes, that the page stretches and blurs. [BlurHash](https://github.com/woltapp/blurhash) and [ThumbHash](https://github.com/evanw/thumbhash) get a better impression out of about the same number of bytes, so use one of them in a real product.

### Two people ask for the same picture

Medium is not made yet, and 500 people open the link in the same second. Four layers each let one through:

1. **The edge.** Amazon's CloudFront sends the first request on and [lets the others wait for its answer](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html). This is called **request collapsing**.
2. **The shield.** An extra cache layer in front of our servers does the same for all edges together.
3. **The image server** has a list of what it is waiting for, and adds itself to a request that is already open.
4. **The maker.** All requests for one photo go to the same maker, chosen by a [hash of the id](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md), so there it is noticed as well.

If all four fail, two makers make the same picture and store it under the same key. That wastes 330 ms and harms nobody. So no lock is needed. **When doing a thing twice is harmless, coordination only has to be good, not perfect.**

### When there are too many requests

Making is the only expensive thing in this system: 240 ms for a medium one, against less than a millisecond for a lookup. A program that opens old photos one by one can order work faster than we can do it. [A full service should refuse early](https://sanoy24.github.io/system-design-academy-site/async-overload/index.md), so a maker has a fixed number of places, one for each core. Six are for requests and two for new uploads, so that neither can starve the other. When its places are taken it says no **at once**, and the image server sends `small.webp` in place of the size that was asked for.

That answer is right for a moment only, so it goes out with `max-age=10`. It has a second trap. The answer must **not** carry `ETag: W/"medium.webp"`. Otherwise the browser asks ten seconds later "is `medium.webp` still current?", gets 304, and keeps the small picture as if it were the medium one. It carries the tag of what it is, `W/"small.webp"`.

A person whose browser needs JPEG gets 503 in this case. There is no small JPEG to fall back on, and 3 of 100 are few.

## Hard decision 2: how does a photo disappear?

Copies are the point of this system, and now they are the problem. After Mia's delete a copy can be in six places:

1. Object storage: the original and up to eight variants.
2. The shield and the edges of the CDN.
3. Sam's browser.
4. A maker that is making one more at this moment.
5. The network, as an answer on its way.
6. Everywhere else: Sam's screenshot, a search engine, another website, an open page.

There are three tools, and none is enough by itself.

**An end.** Each answer says how long it may be kept. This works for every cache that follows the rules, also for those we do not know, and also when everything of ours is broken. It is slow.

**Asking again** (revalidation). After its end a cache does not fetch the picture again. It asks "is it still current?" and gets a 304 without bytes, or a 410. This makes short lifetimes cheap.

**Taking back** (purge). We call the CDN: "forget this photo". It works in seconds, and only for the CDN. [It cannot reach a browser](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md#purging-and-versioned-urls).

### Add up the hour

The end gives the guarantee, so work it out first. Our answer says `max-age=1800`, half an hour. Do the half hours of the shield, the edge and the browser add up to an hour and a half? No. Each cache sends an `Age` header, the seconds since **our server** last confirmed the answer, and [the next cache counts from there](https://www.rfc-editor.org/rfc/rfc9111.html#section-4.2.3). A copy that has been at the edge for 25 minutes has five left in Sam's browser. All of them share **one** half hour.

But other things do add to it:

| What can be late | At most |
|---|---|
| The image server reads a replica that lags behind. A replica more than 60 s behind is not used | 60 s |
| The image server remembers a row that it has read | 30 s |
| `max-age` | 1,800 s |
| `stale-if-error`: our servers are away, and caches may go on with old copies | 1,200 s |
| **Together** | **3,090 s, or 51.5 minutes** |

So without any purge, and with our servers failing at the worst moment, the hour holds. On a normal day a copy ends within 31.5 minutes.

`stale-if-error` buys 20 minutes of repair time in which visitors notice nothing, at least for photos that are at the edge already. Without it, one crash of the image servers makes pictures disappear all over the world. With a day of it, as in many examples, a deleted photo stays visible for a day in the wrong week.

**What does the short life cost?** The last table of `when.py` shows it. With 30 minutes, 286 of 1,000 requests at the edges travel on to our image servers. With copies that live for ever it would be 15. This is the price of the promise: 1,320 questions a second on average, 4,000 at the peak. Most are answered by a 304 without bytes. A photo never changes, so its ETag follows from the name, and the server needs no look into object storage. It needs only one row: is the photo deleted?

### Check what your CDN really does

The table holds only if the CDN follows the headers. The defaults do not all help:

- **CloudFront serves old copies on errors even if you do not ask for it.** Without `stale-if-error`, it [returns the stale object](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html) if it still has one. So write the directive, and set the Maximum TTL to 3,000 seconds, which limits both.
- **A Minimum TTL above 0 wins over `no-store`.** The same page warns that CloudFront then uses the minimum even with `no-cache`, `no-store` or `private`. Ours is 0.
- **CloudFront keeps a 404 for 10 seconds** through its [error caching minimum TTL](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/HTTPStatusCodes.html), or longer if your answer says so. We set that minimum to 0, or "being prepared" would stick. And **410 is not in its lists of codes that it keeps**, so each request for a deleted photo would travel to our servers. With this CDN, let the image servers send 404 with `max-age=60` for a deleted picture. The API can go on saying 410.
- **Cloudflare can make the browser's copy live longer than you said.** If the option Browser Cache TTL is higher than your `max-age`, [your header is overridden](https://developers.cloudflare.com/cache/how-to/edge-browser-cache-ttl/set-browser-ttl/). Choose "Respect Existing Headers".
- **Cloudflare ignores `stale-if-error`** when [Always Online](https://developers.cloudflare.com/cache/concepts/cache-control/) is switched on. A service whose job is to show old pages does not fit this promise.
- **Browsers do not support `stale-if-error`** at all, [says MDN](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control#browser_compatibility). So the 20 minutes are for the CDN only.

One good behaviour is documented by both. A 410 is not an error in the sense of `stale-if-error`. If the origin answers 4xx, that answer goes out, and not the old copy.

### The simple delete, and its races

The delete itself looks easy: destroy the files, purge the CDN. The trouble is what is **already moving**. `delete.py` tries it. It has one photo, a maker, an image server, an edge and the worker that destroys. From each state it takes every step that anybody could do next, including the death of the maker, until no new state appears. When all is over it asks three questions, and prints the shortest way to a bad end. This is **model checking**, as in [the last design](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#prove-it).

```python
from collections import deque, namedtuple

# One photo with one variant on demand, one maker, one image server,
# one edge and the worker. Each number is "how far that part has got".
State = namedtuple("State", "deleted original variant edge "
                            "maker server worker")
START = State(False, True, False, False, 0, 0, 0)
GONE = 9                                   # finished, refused or dead


def quiet(s):
    """No maker holds a picture, and no answer is travelling."""
    return s.maker in (0, GONE) and s.server in (0, GONE)


def steps(s, checks, rereads, second_pass):
    """Everything that anybody could do next."""
    # The maker: read the row, read the original, store, read again.
    if s.maker == 0:
        go = s.original and not (checks and s.deleted)
        yield "maker reads row and original", s._replace(
            maker=1 if go else GONE)
    if s.maker == 1:
        yield "maker stores the variant", s._replace(
            variant=True, maker=2 if rereads else GONE)
        yield "maker dies", s._replace(maker=GONE)
    if s.maker == 2:
        yield "maker reads the row again", s._replace(
            variant=s.variant and not s.deleted, maker=GONE)
        yield "maker dies", s._replace(maker=GONE)

    # The image server: look, then an answer travels to the edge.
    if s.server == 0:
        ok = s.variant and not (checks and s.deleted)
        yield "image server sends 200" if ok else "it refuses", \
            s._replace(server=1 if ok else GONE)
    if s.server == 1:
        yield "edge stores the answer", s._replace(
            edge=True, server=GONE)

    # The delete, and the worker's pass. Any step may be repeated.
    if not s.deleted:
        yield "OWNER DELETES", s._replace(deleted=True, worker=1)
    if s.worker == 1:
        yield "worker destroys the files", s._replace(
            original=False, variant=False, worker=2)
    if s.worker == 2:
        yield "worker purges the edge", s._replace(
            edge=False, worker=3)
    # 15 minutes later nothing from before is still on its way.
    if s.worker == 3 and second_pass and quiet(s):
        yield "second pass: files", s._replace(
            original=False, variant=False, worker=4)
    if s.worker == 4:
        yield "second pass: purge", s._replace(edge=False, worker=5)


def explore(bad, **design):
    """All orders. The shortest story that ends badly, or None."""
    last = 5 if design["second_pass"] else 3
    queue, came = deque([START]), {START: None}
    while queue:
        state = queue.popleft()
        done = state.worker == last and quiet(state)
        if done and bad(state, design):    # the worker went home
            story = []
            while came[state]:
                state, step = came[state]
                story.append(step)
            return len(came), story[::-1]
        for step, new in steps(state, **design):
            if new not in came:
                came[new] = (state, step)
                queue.append(new)
    return len(came), None


QUESTIONS = [
    ("file left in the store", lambda s, d: s.variant),
    ("copy left at the edge", lambda s, d: s.edge),
    ("a visitor next year sees it",
     lambda s, d: s.variant and not d["checks"])]
DESIGNS = [
    ("simple: destroy and purge", (False, False, False)),
    ("+ row is checked first", (True, False, False)),
    ("+ maker reads the row again", (True, True, False)),
    ("+ second pass", (True, True, True))]
told = []
for name, (checks, rereads, second_pass) in DESIGNS:
    print(name)
    for question, bad in QUESTIONS:
        states, story = explore(bad, checks=checks, rereads=rereads,
                                second_pass=second_pass)
        if not story:
            print(f"  {question}: never, in {states} states")
        elif story in told:
            print(f"  {question}: YES, story {told.index(story) + 1}")
        else:
            told.append(story)
            print(f"  {question}: YES, story {len(told)}:")
            for step in story:
                print("     ", step)
```

```text
simple: destroy and purge
  file left in the store: YES, story 1:
      maker reads row and original
      OWNER DELETES
      worker destroys the files
      maker stores the variant
      worker purges the edge
  copy left at the edge: YES, story 2:
      maker reads row and original
      maker stores the variant
      image server sends 200
      OWNER DELETES
      worker destroys the files
      worker purges the edge
      edge stores the answer
  a visitor next year sees it: YES, story 1
+ row is checked first
  file left in the store: YES, story 1
  copy left at the edge: YES, story 2
  a visitor next year sees it: never, in 40 states
+ maker reads the row again
  file left in the store: YES, story 3:
      maker reads row and original
      OWNER DELETES
      worker destroys the files
      maker stores the variant
      maker dies
      worker purges the edge
  copy left at the edge: YES, story 4:
      maker reads row and original
      maker stores the variant
      maker reads the row again
      image server sends 200
      OWNER DELETES
      worker destroys the files
      worker purges the edge
      edge stores the answer
  a visitor next year sees it: never, in 62 states
+ second pass
  file left in the store: never, in 71 states
  copy left at the edge: never, in 71 states
  a visitor next year sees it: never, in 71 states
```

**Story 1.** The maker has read the original. The worker destroys everything, and then the maker stores its new picture. A file of a deleted photo is back. In the simple design the image server gives out whatever is in the store, so this photo can be seen for years, and nobody will ever look for it.

**Checking the row** repairs the third question. The image server asks the database first, and a deleted photo is refused, whatever lies in the store. **This one check carries the promise to the visitor.** It works when the worker is stopped, when object storage is slow, and when a purge is lost.

The file is still there, though. A leak or a subpoena finds it. So the maker **reads the row again after storing**, and destroys its own file if the photo was deleted meanwhile. The order matters. Asking before the store leaves the same gap as before, only smaller.

**Story 3** is the maker that dies between storing and asking. **Stories 2 and 4** are an answer that left our server before the delete and reaches the edge after the purge. Against both helps a **second pass**: 15 minutes later the worker does the same again.

The second pass works because of time and not because of logic. The program says so in its function `quiet`: it starts only when no maker holds a picture and no answer is travelling. In reality we must make that true. A maker is stopped after 60 seconds, a presigned address for an upload ends after 15 minutes, and requests end after 30 seconds.

If you remove the second reading from the last design, the model still finds nothing. Why keep it? Because it does not depend on the clock. A machine that freezes for 20 minutes and then goes on is rare, and it exists. One protection rests on order and one on time, and it takes two unlikely things at once to defeat both.

### Out of our hands

Say it openly on the page with the delete button. We cannot take back:

- a picture that somebody has saved, or a screenshot,
- copies that other sites have made. Search engines have [their own ways to remove a result](https://developers.google.com/search/docs/crawling-indexing/remove-information),
- a page that is open right now. It keeps showing the picture until it is closed. And the **Back** button may show it again, since [browsers keep history apart from the cache](https://www.rfc-editor.org/rfc/rfc9111.html#section-6).

"The photo is no longer available from us within an hour" is a promise that we can keep. "Your photo is deleted from the internet" is not.

## Grow the design, one problem at a time

New parts are outlined in amber.

### Stage 1: one server with a disk

```mermaid
flowchart LR
  B[Browser] --> A[Server<br/>and its disk]
  A --> D[(Database)]
```

1. The browser sends the photo to the server.
2. The server makes four sizes, writes them to its disk, and answers.
3. Visitors get the files from the same server.

For a club with a few thousand photos this is right. Making all sizes at once is no waste when there are few, and deleting means deleting files.

**What breaks next?** 6 TB arrive each day, so a disk of 20 TB is full on the fourth day. And one lost disk loses photos that nobody can make again.

### Stage 2: bytes go around us

```mermaid
flowchart TB
  B[Browser] -->|"1. announce"| A[API servers]
  A --> D[(Database)]
  B ==>|"2. the bytes"| O[(Object storage)]:::new
  A -.->|"3. is it there?"| O
```

1. The API server checks the wish, writes a row, and signs an address.
2. The browser sends 3 MB to object storage.
3. On `complete` the server asks the store whether the object exists.

This answers the first question of the brief: **no, the bytes of an upload do not have to pass through your servers.** At the peak they would be 1.7 Gbit/s in, and the same out again to the store. Worse is the time: on a phone, 3 MB take many seconds, and each upload would occupy a connection and memory for so long. A restart of our servers would break them all. Now an API server handles a few hundred bytes for each photo.

The price is that we see the bytes only afterwards. So nothing is believed before a maker has opened the file.

**What breaks next?** Somebody must still make the pictures. If the API server does it during `complete`, 70 uploads a second need 12 cores, in bursts. A page that opens slowly because a stranger uploads a wedding is a bad neighbour.

### Stage 3: makers and a line

```mermaid
flowchart LR
  A[API servers] -->|"photo and job"| D[(Database)]
  M[Makers]:::new -->|"take a job"| D
  M <-->|"original, variants"| O[(Object storage)]
```

1. `complete` changes the state and adds a **job** in one transaction, and answers 202.
2. A maker takes the job, reads the original, and stores `thumb`, `small` and the placeholder.
3. It sets the photo to `ready`.

The line is a table in the same database, [as in the notification system](https://sanoy24.github.io/system-design-academy-site/design-notifications/index.md). 23 jobs a second are little for it, and "the photo is `processing`, but its job was lost" cannot happen, because one commit stores both. A burst makes the line longer, and nothing else slower.

**What breaks next?** Sam is 15,000 km away. Light in glass needs about 150 ms for the way there and back, and a new connection needs several of them. And 9 Gbit/s leave our building at the peak.

### Stage 4: copies near the visitors

```mermaid
flowchart LR
  S[Sam] --> E[CDN edges<br/>and shield]:::new
  E --> I[Image servers]:::new
  I --> R[(Database<br/>replicas)]:::new
  I --> O[(Object storage)]
```

1. Sam's request ends at an edge nearby. If it has a fresh copy, it answers.
2. Otherwise it asks the **shield**, one cache that all edges share, and only then us.
3. An **image server** checks the row, and then answers 304, sends the file from object storage, or refuses.

Could the CDN read object storage directly? It would be cheaper by six servers. But then nobody would check the row, and story 1 of `delete.py` would be public for ever. The image server exists **for that check**, and for the next stage.

**What breaks next?** The bill. The makers produce medium and large ones for 2 million photos a day, and a good part of them is never opened.

### Stage 5: make the large ones on demand

```mermaid
flowchart TB
  E[CDN] --> I[Image servers]
  I -->|"file is there"| O[(Object storage)]
  I -->|"file is missing"| M[Makers]:::new
  M -->|"make and store"| O
```

This is decision 1. The first year of a million photos costs $66 in place of $398, and the makers become a part that a visitor waits for. That is the price: they need free places, an end after 60 seconds, and the way out with `small.webp`.

**What breaks next?** Deleted photos, abandoned uploads, and files that nobody has asked for in months stay for ever.

### Stage 6: somebody who tidies up

```mermaid
flowchart LR
  D[(Database)] -->|"delete jobs"| W[Worker]:::new
  W -->|"destroy"| O[(Object storage)]
  W -->|"purge"| E[CDN]
```

The **worker** does what nobody waits for: it destroys the files of deleted photos twice, calls the CDN, and removes uploads that were announced and never finished. If it stops, a deleted photo is still refused by the image servers.

Notice what is **not** here. There is no Redis, because an image server remembers a row for 30 seconds in its own memory, and the replicas can answer the rest. There is no message broker, because 23 jobs a second fit in a table. And there is no table of variants: the object store knows best which files it has.

## The finished design

Press **Step** to follow a photo from its upload to its end, one hop at a time. The buttons above the map act for Mia and Sam, the buttons in the parts stop them, and "What goes wrong" chooses an accident.

*An interactive simulation is here on the page: https://sanoy24.github.io/system-design-academy-site/design-image-hosting/*

Predict, then try. Press **Reset** before each one, and leave "What goes wrong" at **Nothing** unless the line says otherwise.

1. **Mia uploads**, **Sam looks**, **Sam looks**. Where does the picture come from the second time?
2. **Mia uploads**, **Sam opens large**, **Sam, empty cache**, **Sam opens large**. How often is the large file made?
3. **Mia uploads**, **Stop** on Makers, **Sam opens large**, **Start** on Makers, **Sam opens large**. What does Sam see each time?
4. **Mia uploads**, **Sam looks**, **Mia deletes**, **Sam looks**, **30 min pass**, **Sam looks**. Can Sam still see the deleted photo?
5. Choose **Slow maker crashes**. **Mia uploads**, **Sam looks**, **Mia deletes**, **10 min pass**, **10 min pass**. Is a file of the deleted photo left?
6. Choose **Purge is lost**. **Mia uploads**, **Sam looks**, **Mia deletes**, **Sam, empty cache**, **30 min pass**, **Sam, empty cache**. What does the lost purge cost?
7. **Mia uploads**, **Sam looks**, **Stop** on Image servers, **30 min pass**, **Sam looks**, **10 min pass**, **Sam looks**, **10 min pass**, **Sam looks**. How long does the edge go on without us?

<details><summary>What happens</summary>

1. From Sam's own browser. The page still asks for the data of the photo, but no request for the picture leaves the phone.
2. Once. The second time the edge has it, and the image servers hear nothing.
3. First the small one, stretched, with `max-age=10`. After **Start** the next request makes the large one.
4. At first, yes: from the browser, which no purge can reach. After 30 minutes the browser must ask, and the answer is 410.
5. Yes, two of them, for a few minutes. The maker stored them after the worker had destroyed everything, and crashed before it read the row again. The second pass destroys them.
6. Time only. The edge gives its copy until 30 minutes are over. Then it asks, and gets 410.
7. At 30 and at 40 minutes it gives its old copy. At 50 minutes it may not, and Sam gets an error. This limit keeps the hour.
</details>

### What each part does

| Part | Its job | What it holds | How many |
|---|---|---|---|
| CDN | Answers near the visitor, joins equal requests | Copies, 30 minutes | A service |
| API servers | Check, sign addresses, answer with page data | Rows, 30 s | 15 |
| Image servers | Check the row, then 304, the file, or a refusal | Rows, 30 s | 6 |
| Makers | Open originals, make variants | The files in work | 12, with 8 cores each |
| PostgreSQL | One row for each photo, and the jobs | **The truth** about what exists and what is deleted | 1 primary, 2 replicas |
| Object storage | Keeps the files | **The originals.** And variants, which can be made again | A service |
| Worker | Destroys, purges, tidies | Nothing | 2 |

**Why 15 API servers?** Each view of a page asks for its data, up to 13,900 a second. An edge may keep it for 30 seconds, which helps only for busy photos, so we do not count on it. We assume, as in [the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#stage-2-several-app-servers), that a server can do 1,500 a second and runs at two thirds, so that losing a zone is no accident.

**Why 12 makers?** `when.py` says 866 ms of a core for each photo in a year, with everything that is made later. For 23 photos a second that is 20 cores on average and 60 at the peak. Of these, 12 are for uploads and 48 for requests. We have 96: 24 places for uploads and 72 for requests. Without one zone, 16 and 48 are left.

### Where the parts stand

```mermaid
flowchart TB
  subgraph A[Zone A]
    a1[5 API, 2 image] ~~~ a2[4 makers] ~~~ a3[(Primary)] ~~~ a4[Worker]
  end
  subgraph B[Zone B]
    b1[5 API, 2 image] ~~~ b2[4 makers] ~~~ b3[(Replica)] ~~~ b4[Worker]
  end
  subgraph C[Zone C]
    c1[5 API, 2 image] ~~~ c2[4 makers] ~~~ c3[(Replica)]
  end
```

- **Without A:** uploads and deletes wait until a replica is promoted, usually a minute or so. New sizes cannot be made in that minute either, since a maker must read the row on the primary after storing. Visitors get `small`. Everything that exists is shown.
- **Without B:** the primary has one replica left, which confirms its commits. The second worker does all jobs.
- **Without C:** the same, with both workers.

In each case 10 API servers carry up to 15,000 requests a second, which is enough for the peak, and 4 image servers get 1,000 each. The makers are then exactly as large as the peak needs. So in the busiest hour some requests find no free place, and people see the small picture for some seconds longer. We accept that. Object storage spreads its copies over zones [by itself](https://sanoy24.github.io/system-design-academy-site/object-storage/index.md#placement-across-failure-domains).

## Follow each request

### Uploading

```mermaid
sequenceDiagram
  participant M as Mia's browser
  participant A as API server
  participant P as Primary
  participant O as Object storage
  Note over M: compute SHA-256
  M->>A: POST /v1/photos
  A->>P: insert "waiting"
  A-->>M: 201, id, address
  M->>O: PUT, 3 MB
  O-->>M: 200
  M->>A: complete
  A->>O: is it there?
  A->>P: "processing" and a job
  A-->>M: 202
```

1. The browser shows the local file at once, and computes its hash.
2. The API server checks size, type and the limit of this person. It inserts the row, and signs the address. Signing is a computation on our side, and no request.
3. The upload is nearly all of the time: at 10 Mbit/s, 2.4 seconds.
4. The store compares length and hash and refuses other bytes.
5. `complete` asks the store with one `HEAD` request. Then one transaction stores the new state and the job.

Then, without Mia waiting:

```mermaid
sequenceDiagram
  participant M as Maker
  participant P as Primary
  participant O as Object storage
  M->>P: take a job, for 2 minutes
  M->>O: get the original
  Note over M: check, decode, resize
  M->>O: put thumb and small
  M->>P: "ready", remove the job
  Note over M: 0 rows? destroy both files
```

The maker takes about 170 ms of computing. The page asks for the state after 1 second and then every 2 seconds, so Mia normally has the link with a picture 1 second after the upload has ended.

Stop anybody anywhere:

| It stops after | What is left | What happens next |
|---|---|---|
| The row | `waiting`, no object | The browser repeats the `POST` with its `upload_id` and gets a new address. Or the worker removes the row after a day |
| The `PUT` | An object, still `waiting` | The browser says `complete`, also hours later |
| The transaction, before the 202 | The job is there | `complete` again changes nothing, and gets 202 |
| The maker has the job | A job until its 2 minutes are over | Another maker takes it |
| One of two files | One file, and the job | Another maker stores both again, under the same keys |

And a file that **kills** its maker, each time? It would go round for ever, taking one maker after another with it. So the attempt is counted when the job is **taken** and not when it fails. The maker that takes a job for the sixth time does not open the file. It sets the photo to `failed` and removes the job, as it does for a file that is refused. The original stays until its owner deletes the photo.

### Opening a photo for the first time

```mermaid
sequenceDiagram
  participant E as Edge and shield
  participant I as Image server
  participant O as Object storage
  participant M as Maker
  E->>I: medium.webp?
  Note over I: row: ready
  I->>O: d/id/medium.webp
  O-->>I: not there
  I->>M: please make it
  M->>O: get the original
  Note over M: 330 ms of a core
  M->>O: put the file
  Note over M: read the row again
  M-->>I: the bytes
  I-->>E: 200, max-age=1800
```

1. The edge does not have the picture, and neither has the shield.
2. The image server reads the row: from its memory if it is younger than 30 seconds, else from a replica. Unknown gives 404, deleted gives 410, both with `max-age=60`.
3. It knows from size and format where the file must be: `v/` for the two that are made ahead, `d/` for the others.
4. The file is missing, so it asks the maker that belongs to this photo.
5. The maker stores the file **before** it answers, and then reads the row again on the primary. If the photo was deleted meanwhile, it destroys the file and says 410.

If the maker dies before the store, nothing has happened, and the image server gets no answer. If it dies after, the file is there, and the next visitor gets it. In both cases this visitor gets `small.webp` for ten seconds.

For the second visitor in the same region nothing of this happens. After half an hour the edge asks `If-None-Match: W/"medium.webp"`, the image server reads the row, and answers 304.

### Deleting

```mermaid
sequenceDiagram
  participant A as API server
  participant P as Primary
  participant W as Worker
  participant O as Object storage
  A->>P: "deleted" and a job
  Note over A: answer 204
  W->>P: take the job
  W->>O: destroy its files
  Note over W: purge /p/id/ at the CDN
  W->>P: done, pass 2 is due later
```

1. **The commit is the delete.** From now on each image server refuses, as soon as it reads the row again: within 30 seconds, plus the delay of its replica, normally far below a second.
2. The worker lists the two prefixes and destroys what it finds, then the original.
3. It purges the CDN. At CloudFront this takes effect [in under 5 seconds](https://aws.amazon.com/blogs/networking-and-content-delivery/manage-caches-with-precision-using-amazon-cloudfront-invalidation-by-cache-tag/) in 95 of 100 cases.
4. One transaction removes this job and adds the second pass.

The order in step 2 and 3 has a reason. If the purge came first, an edge could fetch the picture again before the files are gone, from an image server that still remembers the row. The other order leaves the smaller gap, and the second pass closes it.

If the worker dies anywhere, its job comes back after 2 minutes, and everything is done again. Destroying what is gone is not an error.

**The row stays**, without its placeholder, which is a small picture of the photo after all. A row that says "deleted" is called a **tombstone**. Without it, a late maker would find no row and could not tell "deleted" from "not known yet".

## Store the data

| Question | How often | How it is found |
|---|---|---|
| May this photo be shown? | Up to 4,000 a second, less what the memory answers | Primary key, on a replica |
| Data for the page | Up to 13,900 a second, less what the memory answers | Primary key, on a replica |
| Store a new photo, once for each `upload_id` | 23 a second | Unique key |
| Which job is next? | 12 makers and 2 workers, several times a second | Index on kind and time |
| Which uploads were never finished? | Once an hour | A partial index, nearly empty |

### The tables

```sql
CREATE TABLE photos (
  photo_id    text PRIMARY KEY,          -- 16 random characters
  owner_id    bigint NOT NULL,
  upload_id   uuid NOT NULL,             -- made by the browser
  state       text NOT NULL DEFAULT 'waiting' CHECK (state IN
              ('waiting', 'processing', 'ready', 'failed',
               'deleted')),
  type        text NOT NULL,
  bytes       integer NOT NULL CHECK (bytes BETWEEN 1 AND 26214400),
  sha256      bytea NOT NULL CHECK (length(sha256) = 32),
  width       integer,                   -- after turning upright
  height      integer,
  placeholder bytea CHECK (length(placeholder) <= 64),
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz,
  UNIQUE (owner_id, upload_id)
);
CREATE INDEX photos_waiting ON photos (created_at)
  WHERE state = 'waiting';

CREATE TABLE jobs (
  photo_id  text NOT NULL REFERENCES photos,
  kind      text NOT NULL CHECK (kind IN ('make', 'destroy')),
  pass      smallint NOT NULL DEFAULT 1,
  due_at    timestamptz NOT NULL DEFAULT now(),
  attempts  smallint NOT NULL DEFAULT 0,
  PRIMARY KEY (photo_id, kind, pass)
);
CREATE INDEX jobs_due ON jobs (kind, due_at);
```

| photo_id | state | width, height | deleted_at |
|---|---|---|---|
| `q7Rk2mXw9LsT4vNb` | `ready` | 3000, 4000 | |
| `Zc81hQpL0aYtWm3e` | `processing` | | |
| `m4Vb7TgKx2RsN9dU` | `deleted` | 4080, 3072 | 2026-12-27 10:02 |

With a million rows, PostgreSQL 18 used 314 bytes for each photo, indexes included. So a year adds 229 GB. Finding a row by its key, on the same laptop on battery, went at 43,900 to 47,400 a second in three runs with 16 connections. We need up to 18,000. But a million rows fit in memory, and those of a year do not. Then a lookup may have to read from disk. Recent photos get most views, so most of what is needed is in memory all the same.

After two years the disks of 500 GB are nearly full. A restore at 200 MB/s then takes 40 minutes. That is the moment to cut the table into [shards](https://sanoy24.github.io/system-design-academy-site/partitioning-sharding/index.md) by `photo_id`. It is easy here: every question names one photo, and none needs two.

**Why no table of variants?** It would grow by four rows for each photo, be written by makers and by the lifecycle rule (which cannot write into our database), and be wrong after each crash. The question "does this file exist?" has an exact answer in the object store, and one request finds it.

### Take a job, finish a job

These statements were tried on PostgreSQL 18. A maker with two free places takes two jobs:

```sql
WITH next AS (
  SELECT photo_id, kind, pass FROM jobs
  WHERE kind = 'make' AND due_at <= now()
  ORDER BY due_at LIMIT 2 FOR UPDATE SKIP LOCKED
)
UPDATE jobs SET due_at = now() + interval '2 minutes',
                attempts = attempts + 1
FROM next WHERE jobs.photo_id = next.photo_id
  AND jobs.kind = next.kind AND jobs.pass = next.pass
RETURNING jobs.photo_id, attempts;
```

`SKIP LOCKED` leaves out the rows that another maker is just taking. Moving `due_at` two minutes ahead is a **lease**: if the maker dies, the job is due again. With 50,000 jobs in line the plan read three pages of `jobs_due` to find the two, so a long line does not make taking slower.

When the files are stored:

```sql
WITH ready AS (
  UPDATE photos SET state = 'ready', width = $2, height = $3,
                    placeholder = $4
  WHERE photo_id = $1 AND state = 'processing' RETURNING photo_id
), gone AS (
  DELETE FROM jobs WHERE photo_id = $1 AND kind = 'make'
)
SELECT count(*) FROM ready;
-- 0: another maker was first, or the photo was deleted.
-- Read the state. If it is 'deleted', destroy v/{id}/ again.
```

And the delete, in one statement and so in one transaction:

```sql
WITH gone AS (
  UPDATE photos SET state = 'deleted', deleted_at = now(),
                    placeholder = NULL
  WHERE photo_id = $1 AND owner_id = $2 AND state <> 'deleted'
  RETURNING photo_id
)
INSERT INTO jobs (photo_id, kind)
SELECT photo_id, 'destroy' FROM gone;
```

If a maker finishes and Mia deletes in the same moment, both want the same row. The database lets one go first. Either the maker is first, and then the delete finds `ready` and changes it. Or the delete is first, and the maker's `state = 'processing'` no longer fits. There is no third way.

### Every key and its lifetime

| Where | Key | Lives |
|---|---|---|
| Object storage | `o/{id}`, the original | Until the delete |
| | `v/{id}/thumb.webp`, `v/{id}/small.webp` | Until the delete |
| | `d/{id}/{size}.{format}`, the other six | 90 days, by a lifecycle rule |
| Image server and API server | `photo_id`: state, width, height | 30 s |
| Edge and browser | `/v1/photos/{id}`, if `ready` | 30 s |
| Edge, shield, browser | `/p/{id}/{size}.{format}` | 30 minutes together, and 20 more on errors |
| | The same, with 404 or 410 | 60 s, and not at all while `processing` |

### The jobs in the background

| Job | Who, how often | If it dies halfway |
|---|---|---|
| Make thumb, small, placeholder | Makers, always | The lease ends, another maker does it again |
| Destroy and purge, two passes | Worker, always | The same |
| Remove uploads that never came | Worker, each hour | The rows are still there. Runs again |
| Destroy `d/` after 90 days | The object store, each day | Not ours |
| Compare all objects with all rows | Worker, each week | Runs again |

When pass 1 is done, one statement orders pass 2:

```sql
WITH done AS (
  DELETE FROM jobs
  WHERE photo_id = $1 AND kind = 'destroy' AND pass = 1
  RETURNING photo_id
)
INSERT INTO jobs (photo_id, kind, pass, due_at)
SELECT photo_id, 'destroy', 2, now() + interval '15 minutes'
FROM done;
```

Uploads that were announced and never finished:

```sql
BEGIN;
SELECT photo_id FROM photos
WHERE state = 'waiting' AND created_at < now() - interval '1 day'
ORDER BY created_at LIMIT 500 FOR UPDATE SKIP LOCKED;
-- delete the objects o/{id} of these rows, then:
DELETE FROM photos WHERE photo_id = ANY ($1);
COMMIT;
```

The locks matter. If the browser says `complete` for one of them right now, it waits, and then finds no row: 404, and it starts again. Without the lock the photo could become `processing` with its original just destroyed. And a repeated `POST` for a waiting photo sets `created_at = now()`, so that no address is ever handed out for a row that is about to go.

Once a week the store gives a list of all its objects ([an inventory](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-inventory.html)). It is loaded into a table and compared, in both directions:

```sql
SELECT DISTINCT stored.photo_id          -- files that must not exist
FROM stored LEFT JOIN photos USING (photo_id)
WHERE photos.photo_id IS NULL OR state = 'deleted';

SELECT photo_id FROM photos              -- photos without an original
WHERE state = 'ready' AND created_at < $1 AND NOT EXISTS (
  SELECT 1 FROM stored WHERE key = 'o/' || photo_id);
```

`$1` is the time of the list, so that photos uploaded since then do not count as missing. The first question catches whatever both passes have missed. The second must always give nothing. One row is a lost photo, and wakes somebody.

## Build it

The part that is most often wrong is the maker, because it works with every photo of the developer and fails with those of strangers. `maker.py` is one that can be used. It needs Pillow. Read `open_original` first.

```python
import io
import warnings
from PIL import Image, ImageCms, ImageDraw, ImageOps

MOST_PIXELS = 50_000_000
SIDES = {"thumb": 160, "small": 480, "medium": 1080, "large": 2048}
TYPES = ["JPEG", "PNG", "WEBP"]           # nothing else is even tried
SRGB = ImageCms.createProfile("sRGB")
warnings.simplefilter("ignore", Image.DecompressionBombWarning)


class Refused(Exception):
    pass


def open_original(data, side):
    """Checked, upright, in sRGB, without anything but pixels."""
    try:
        image = Image.open(io.BytesIO(data), formats=TYPES)
        # Only the header has been read so far.
        if image.width * image.height > MOST_PIXELS:
            raise Refused(f"{image.width} x {image.height} pixels")
        width, height = image.size
        if image.getexif().get(0x0112, 1) >= 5:     # lies on its side
            width, height = height, width
        image.draft("RGB", (2 * side, 2 * side))    # JPEG: read less
        image = ImageOps.exif_transpose(image)      # decodes
        profile = image.info.get("icc_profile")
        if profile and image.mode == "RGB":
            image = ImageCms.profileToProfile(
                image, ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                SRGB)
        layer = image.convert("RGBA")
    except Refused:
        raise
    except Exception as error:            # any broken file ends here
        raise Refused(type(error).__name__)
    clean = Image.new("RGB", layer.size, "white")   # new: no metadata
    clean.paste(layer, mask=layer.getchannel("A"))
    return clean, width, height


def variant(clean, size, form):
    image = clean.copy()                  # thumbnail() never enlarges
    image.thumbnail((SIDES[size],) * 2, Image.Resampling.LANCZOS)
    out = io.BytesIO()
    if form == "webp":
        image.save(out, "WEBP", quality=82, method=2)
    else:
        image.save(out, "JPEG", quality=85, progressive=True)
    return out.getvalue()


def after_upload(data):
    clean, width, height = open_original(data, SIDES["small"])
    files = {f"{size}.webp": variant(clean, size, "webp")
             for size in ("thumb", "small")}
    shape = (4, 3) if width >= height else (3, 4)
    placeholder = clean.resize(shape, Image.Resampling.BOX).tobytes()
    return width, height, placeholder, files


# --- Four uploads -------------------------------------------------
def photo_with_place():
    image = Image.new("RGB", (4000, 3000), "skyblue")
    ImageDraw.Draw(image).rectangle((0, 1800, 4000, 3000), "green")
    exif = Image.Exif()
    exif[0x0112] = 6                      # "turn me to the right"
    exif[0x8825] = {1: "N", 2: (52.0, 5.0, 24.0),
                    3: "E", 4: (4.0, 18.0, 0.0)}      # the place
    out = io.BytesIO()
    image.save(out, "JPEG", exif=exif)
    return out.getvalue()


def bomb():
    out = io.BytesIO()
    Image.new("1", (13_000, 13_000)).save(out, "PNG")
    return out.getvalue()


good = photo_with_place()
place = Image.open(io.BytesIO(good)).getexif().get_ifd(0x8825)
print("place in the original:", place[2], place[1],
      place[4], place[3])
uploads = {"holiday.jpg": good, "bomb.png": bomb(),
           "half.jpg": good[:len(good) // 2],
           "page.jpg": b"<script>alert(1)</script>"}
for name, data in uploads.items():
    print(f"\n{name}: {len(data):,} bytes")
    try:
        width, height, placeholder, files = after_upload(data)
    except Refused as reason:
        print("  failed:", reason)
        continue
    print(f"  ready: {width} x {height}, "
          f"placeholder {len(placeholder)} bytes")
    for file, made in files.items():
        image = Image.open(io.BytesIO(made))
        print(f"  {file}: {image.size}, {len(made):,} bytes, "
              f"metadata: {dict(image.getexif()) or 'none'}")
```

```text
place in the original: (52.0, 5.0, 24.0) N (4.0, 18.0, 0.0) E

holiday.jpg: 192,122 bytes
  ready: 3000 x 4000, placeholder 36 bytes
  thumb.webp: (120, 160), 208 bytes, metadata: none
  small.webp: (360, 480), 628 bytes, metadata: none

bomb.png: 20,588 bytes
  failed: 13000 x 13000 pixels

half.jpg: 96,061 bytes
  failed: OSError

page.jpg: 25 bytes
  failed: UnidentifiedImageError
```

Go through the five decisions in `open_original`.

1. **Only three types are tried.** The library can read dozens of formats, and each is code that a stranger could attack. The type is taken from the bytes. The name `page.jpg` and the header of the upload prove nothing.
2. **Count the pixels before decoding.** `Image.open` reads only the header. The bomb is 20 KB and claims 169 million pixels. Opened without this check, that file made the program grow from 24 MB to **868 MB**. Ten of them at the same time stop a server. The library has its own limit, but at [about 89 million pixels it only warns](https://pillow.readthedocs.io/en/stable/reference/Image.html), and it raises an error at twice that. 50 megapixels are enough for nearly every phone. At 4 bytes for each pixel, a maker needs up to 200 MB for each of its 8 places, and some for the copies.
3. **`draft` saves work.** A JPEG is stored in blocks of 8 × 8 pixels, and a decoder can make 4 × 4 or 2 × 2 out of each directly. For our small sizes, decoding at half the width took 110 ms in place of 185 on average, in one test with the ten photos.
4. **Turn it upright, and then drop everything but the pixels.** A phone stores the picture as the sensor saw it, and a note "turn me to the right". Whoever drops the notes first gets pictures that lie on their side.
5. **Convert the colours to sRGB.** Many phones store wider colours, and a profile that explains them. Without the profile the numbers mean something else, and faces look pale. So convert first, and then drop the profile.

The new image on a white ground has no metadata, because it was never given any. This is safer than a list of fields to remove, which would miss the next one. A photo often contains a small preview of itself too, sometimes from before it was cropped. That is gone as well.

All broken files end in one place, as `Refused`. A photo of a stranger must never raise an error that nobody has planned.

## What it costs

`cost.py` uses the list prices of Amazon in Virginia, from [its public price files](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/using-ppslong.html): storage as published on 14 December 2026, CloudFront on 18 December, read on 27 December. It counts all views as coming from the United States and Europe. The other continents cost more. It assumes that 400 of 1,000 requests travel from an edge to the shield.

```python
HOURS, G = 730, 2**30              # a month; Amazon's "GB"
END = float("inf")


def tiers(amount, steps):
    """Each part of the amount at the price of its own step."""
    total, start = 0, 0
    for end, price in steps:
        total += max(0, min(amount, end) - start) * price
        start = end
    return total


STANDARD = [(51_200, .023), (512_000, .022), (END, .021)]
EDGE = [(10_240, .085), (51_200, .08), (153_600, .06),
        (512_000, .04), (1_048_576, .03), (5_242_880, .025),
        (END, .02)]
UPLOADS, VIEWS = 60e6, 12e9        # a month
COLD = 20e-6 + .33 * (3e6 / G * .03 + 10e-6)     # move, read again
UP = UPLOADS * 3e6 / G             # GB of new originals a month

traffic = {
    "CDN, bytes: 960 TB": tiers(VIEWS * 80e3 / G, EDGE),
    "CDN, requests": VIEWS * 1e-6 + VIEWS * .4 * .75e-6,
    "requests to object storage":
        UPLOADS * 5 * 5e-6 + VIEWS * .286 * .4e-6,
}
machines = {
    "12 makers, 8 cores each": 12 * .29 * HOURS,
    "15 API, 6 image servers, 2 workers": 23 * .0725 * HOURS,
    "3 databases, 500 GB": 3 * (.478 * HOURS + 500 * .115),
}
steady = sum(traffic.values()) + sum(machines.values())


def storage(month, move):
    """Dollars in that month for (originals, all variants)."""
    small = UPLOADS * 45e3 * month / G
    demand = UPLOADS * 106e3 * 365 / 30 / G      # full after 90 days
    fresh = min(month, 3 if move else END) * UP
    old = month * UP - fresh
    return (tiers(fresh, STANDARD) + old * .004
            + (UPLOADS * COLD if old else 0),
            (small + demand) * .021)


for name, dollars in (traffic | machines).items():
    print(f"{name:38}{dollars:9,.0f}")
print(f"{'without storage, each month':38}{steady:9,.0f}")
print("\n        all originals ready      old ones in a cold class")
print("month   originals     total      originals     total")
for month in (1, 6, 12, 24, 36, 60):
    row = f"{month:5}"
    for move in (False, True):
        first, rest = storage(month, move)
        row += f"{first:12,.0f}{steady + first + rest:10,.0f}   "
    print(row)
first = next(m for m in range(1, 99) if storage(m, False)[0]
             > traffic["CDN, bytes: 960 TB"])
print()
print(f"originals cost more than the CDN's bytes from month {first}")
total = steady + sum(storage(12, True))
print(f"after a year, a million views: {total / 12000:.2f} dollars; "
      f"a photo: {total / UPLOADS * 100:.2f} cents")
print(f"purging each deleted photo twice, 3% of the uploads: "
      f"{UPLOADS * .03 * 2 * .005:,.0f}")
```

```text
CDN, bytes: 960 TB                       36,089
CDN, requests                            15,600
requests to object storage                2,873
12 makers, 8 cores each                   2,540
15 API, 6 image servers, 2 workers        1,217
3 databases, 500 GB                       1,219
without storage, each month              59,539

        all originals ready      old ones in a cold class
month   originals     total      originals     total
    1       3,739    64,845          3,739    64,845   
    6      21,686    83,055         16,185    77,554   
   12      42,808   104,494         20,208    81,894   
   24      85,053   147,373         28,255    90,574   
   36     127,298   190,251         36,301    99,255   
   60     211,787   276,008         52,394   116,615   

originals cost more than the CDN's bytes from month 11
after a year, a million views: 6.82 dollars; a photo: 0.14 cents
purging each deleted photo twice, 3% of the uploads: 18,000
```

Not included: people, support, logs, backups, tax, and the discounts that everybody of this size negotiates.

**The largest line changes.** In the first month, the bytes of the CDN are more than half of the bill, and storage is 6%. But traffic is the same each month, and storage is not. Each month brings 180 TB of new originals, and each of them must be paid again in **every** month that follows. So the line grows by about $3,500 a month, for ever. In month 11 it passes the CDN's bytes. After five years it is three quarters of the bill.

An engineer who looks at the bill in March works on traffic. The same engineer should have looked at the slope.

**What does that change in the design?** Originals are written once, read when a variant is made, and then hardly ever. After 90 days they move to a colder class. We take S3 Glacier Instant Retrieval: [the same milliseconds for a read](https://docs.aws.amazon.com/AmazonS3/latest/userguide/glacier-storage-classes.html), $0.004 for a GB and month in place of $0.021, and a price for each GB that is read. The sum in the program contains the move ($0.02 for 1,000 objects) and the reads for variants that are made after 90 days, 0.33 for each photo in `when.py`. After five years it saves about $159,000 **each month**.

Three rules of such classes bite the careless:

- There is a smallest size. An object under 128 KB [is charged as 128 KB](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html) in these classes. A thumb of 6 KB would cost 21 times its size. So move originals, never small variants.
- There is a shortest stay, 90 days here. Who deletes earlier pays for the rest.
- Reading costs. If somebody decides to make all old photos again in a new format, that is $0.03 for each GB: $60,000 for the 2.2 PB of one year.

**The CDN's requests are the third line**, $15,600, as much as three times all our servers. A page that shows 50 thumbs makes 50 requests. If they were free, thumbs could be smaller and more. They are not.

**A purge has a price too.** This list asks $0.005 for each path or tag after the first 1,000 in a month. If 3% of the photos are deleted, two passes for 60,000 photos a day cost **$18,000 a month**, more than all machines together, for something that `max-age` does within half an hour for nothing. There is a limit as well: [one wildcard purge a second](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/cloudfront-limits.html), or 150 single paths or **cache tags**. We would need 1.4 a second on average. So on this CDN:

- each picture carries a tag with the id of its photo, and the worker purges the tag and not `/p/{id}/*`,
- it does so only if the person ticks "This is urgent", or if our own team removes the photo. For the others, the end does the work.

Cloudflare documents [limits for purges and not a price for each](https://developers.cloudflare.com/cache/how-to/purge-cache/): on its largest plan 50 requests a second, with up to 100 tags or prefixes in one. There you purge every time, as our map does. **The design is the same, and the price list decides about one line of it.** This is safe only because the promise never rested on the purge.

### How much of it do you need?

| Size | Build | Leave out |
|---|---|---|
| **Start**, up to some 10,000 uploads a day | Two servers that do everything, one managed database with a standby, object storage with presigned uploads, a CDN. All sizes made after the upload | Variants on demand, a separate image server |
| **Growing**, towards some 100,000 | Makers of their own, the mix, the end after 90 days | A shield, if one region has most of the visitors |
| **Large**, our brief | All of it, and the cold class | Shards, for about two years |

What must be right from the first day, because it is hard to change later: originals private and never served, sizes from a fixed list, the size in the address, two prefixes, `max-age` with a reason, and a row that is asked before each answer.

If you do not want to run makers at all, several CDNs sell [resizing at the edge](https://developers.cloudflare.com/images/). You pay for each variant and leave the bombs to them. The questions about sizes, originals and deleting stay with you.

## Find the limits, then scale

**At 5 times the uploads**, 60 makers, and the database is cut into shards. Nothing new is needed, since each photo is independent of all others.

**The first real limit is a flood of old photos.** A search engine that reads a million old pages asks for a million pictures that are made on demand. A crawler with 1,000 requests a second needs 350 cores, and we have 72 places. The makers refuse, the crawler gets small pictures, and so do people. So a crawler has its own limit at the CDN, and gets only sizes that exist.

**The second is a change for all.** Suppose a release changes how addresses look. All edges are empty at once, and not 286 but close to 1,000 of 1,000 requests come to us, each with bytes. Wolt met this when it added new formats: its cache had answered over 98% of the requests, and then [the cold cache and the heavier work overloaded the service](https://careers.wolt.com/en/blog/tech/enhancing-user-experience-with-advanced-image-formats). Change addresses for 1% of the photos first, then for 10%.

**The third is the size of the table**, [as shown above](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#the-tables).

## When parts fail

| What fails | What people notice | Why, and what we do |
|---|---|---|
| One API server | Nothing, or one repeated request | The balancer removes it. `upload_id` makes the repetition safe |
| All API servers | No uploads, no deletes, no new page data. Pictures go on | Pictures use other servers |
| The primary | For about a minute no uploads, no deletes, and `small` for sizes that do not exist yet | A replica takes over. If that lasts over 60 s, all replicas count as too old, and the edges go on alone |
| All of PostgreSQL | Pictures only from the edges, for 20 to 50 minutes. Then none | We rather show nothing than a deleted photo |
| CDN | No pictures | Sending 9 Gbit/s ourselves is not possible. A second CDN, prepared, is the only help |
| Image servers | The same as without PostgreSQL | `stale-if-error`. Start them within 20 minutes, or people notice |
| Object storage | No uploads. The edges show what they have, and 304 still works | An ETag needs only the name |
| Makers | New photos stay "being prepared". Medium and large are shown small | The jobs wait. Nothing is lost |
| One maker | Its requests get `small` for some seconds | Its jobs are due again after 2 minutes, its photos go to others |
| Worker | Nothing | Refused at once, destroyed later. An alarm on the age of its oldest job |
| A zone | See [where the parts stand](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#where-the-parts-stand) | |
| A bad release of the maker | New pictures are wrong, sideways or grey | Originals are untouched. Make them again |

Two rows deserve a second look.

**All of PostgreSQL away.** Many would let the image servers answer without the check: "better a picture than none". It is a real choice, and it is made by the brief. If deleting means that a person is protected, an outage must not undo it. If your photos are pictures of products, choose the other way.

**After a long failure** the edges are empty, and all visitors come back at once. This is the flood described above. Let the image servers accept a fixed number of requests at a time and refuse the rest with 503. Each accepted one fills the edge, and after some minutes the edges carry the load again.

## Run it every day

The general part is in [the first design](https://sanoy24.github.io/system-design-academy-site/design-url-shortener/index.md#run-it-every-day). This is special here:

**Release a maker** on one machine first, and compare: for 1,000 recent photos make the pictures with the old and the new version. Look at the sizes in bytes, at width and height, and at twenty pictures with your eyes. A bug in the orientation does not raise any error.

**When a mistake is in the pictures**, for example too low a quality for three days: add jobs of kind `make` for the photos of these days, a few thousand at a time, and set `v/` right. The `d/` files of these photos are deleted, and come back by themselves. The addresses stay, so visitors see the better picture after half an hour. This is one reason to keep originals.

**A photo that exists only once.** The worker has the right to destroy originals, and one wrong `WHERE` destroys the wrong ones. So the originals live in a bucket of their own with **versioning**: a delete [only hides the object behind a marker](https://docs.aws.amazon.com/AmazonS3/latest/userguide/DeletingObjectVersions.html), and a rule removes the bytes 7 days later. With 3% deletes this keeps 1.3 TB more, some $26 a month. Nobody but two named people can read such a hidden version. Say it in the privacy notice: gone from view within an hour, **destroyed within 8 days**. For photos that the law tells you to destroy at once, the worker deletes the version itself.

Know what your store does without being asked. Google's Cloud Storage [keeps deleted objects for seven days by default](https://docs.cloud.google.com/storage/docs/soft-delete) in new buckets. If nobody knows that, the privacy notice is wrong.

**Restore the database to an earlier time.** You go back from 10:05 to 9:55. Mia deleted the photo at 10:00, and now its row says `ready` again. A restored database has forgotten the deletes, [as with the pastes](https://sanoy24.github.io/system-design-academy-site/design-pastebin/index.md). The steps:

1. Stop the worker and the makers. Let the image servers answer 503. The edges go on for up to 50 minutes, so there is time, and not more.
2. Restore to a new machine, and look at it.
3. Take a fresh list of the originals. Run the second question of the weekly comparison: `ready`, but without an original. These were deleted after 9:55. Set them to `deleted`. If the worker was behind at that time, some deletes are not among them, so also repeat those in the log of the API servers.
4. If the number is far larger than the deletes of ten minutes, stop and think. Something else is wrong.
5. Photos uploaded after 9:55 have objects and no rows. Their owners upload again. Do not let the worker clean them up for a week.
6. Open for 1% of the photos, then for all.

**Rights.** An API server may sign uploads under `o/`, and nothing else. An image server may read `v/` and `d/`. A maker may read `o/`, and write and delete under `v/` and `d/`. Only the worker may delete under `o/`. In the database the makers may change `photos` and `jobs`, and the image servers read three columns.

## Know that it works

| Measure | Normal | Wake somebody when |
|---|---|---|
| Picture requests without a 5xx, seen from outside | Over 99.95% | Below 99.5% for 5 minutes |
| From `complete` to `ready`, 99th percentile | Under 5 s | Over 60 s for 10 minutes |
| **Test photo**: uploaded, opened from five regions, deleted, asked again after an hour | Refused everywhere | **At the first one that answers** |
| Oldest job of kind `destroy` that is due | Under a minute | Over an hour |
| Delay of each replica | Under a second | Over 60 s, since its image servers stop |
| Photos without an original | **0** | At the first one |

**The test photo** is the only measure of the real promise. All others look at our parts. It runs every ten minutes, and it asks **the edges**, with an empty cache, in every region. It would find a CDN setting that somebody has changed with good intentions.

**What does 99.95% allow?** 22 minutes in a month without pictures, or 6 million failed requests of 12 billion. `stale-if-error` hides 20 minutes of them for photos at the edge.

Look at these in working hours:

- **Requests that reach the image servers**, about 286 of 1,000. A jump means that a header or an address has changed.
- **Share of `small` sent in place of another size.** Near zero. If it grows, makers are missing.
- **Share of `failed`.** Under 1%. A jump on one day is usually a new phone with a new format, and not an attack.
- **Bytes under `d/`.** Should stop growing after 90 days. If not, the lifecycle rule does not work.

## Security and abuse

**Your makers open files from strangers.** A decoder is a large program in a language where a wrong length means writing into foreign memory. In 2023 such a fault was found in [libwebp, the library that nearly everybody uses for WebP](https://nvd.nist.gov/vuln/detail/CVE-2023-4863). A picture was enough to attack. So assume that a maker will be taken over one day, and make that boring:

- Decode in a process of its own, without a network, with at most 1 GB of memory and 30 seconds. The parent fetches and stores.
- The maker has no rights that are not in the list above. It cannot read the table of users, and cannot delete an original.
- Update the library within a day when a fault is published, and not with the next release.

**The size bomb** was [tried above](https://sanoy24.github.io/system-design-academy-site/design-image-hosting/index.md#build-it): 20 KB that become 868 MB. The check of the pixels must come before the decoding, and must be your own.

**The place in the photo.** Phones write where a photo was taken. In 2012 a magazine published a picture of a man who was hiding from the police, and [the coordinates were still in the file](https://www.wired.com/2012/12/oops-did-vice-just-give-away-john-mcafees-location-with-this-photo/). It is not rare: 5 of the 10 public photos measured for this chapter contain a latitude. Mia's kitchen is at Mia's home. Our variants have no metadata, and originals are never served. If you ever add "download the original" for the owner, make sure that the address is not one that can be shared.

**A picture that is a web page.** A file can be a valid image and valid HTML at once. If it is served from your domain and a browser believes the wrong half, a stranger's script runs on your site. We serve only what our makers have written, with the right type and `nosniff`.

**Others who use you as their disk.** Somebody puts your addresses into a page with a million visitors, and you pay the $0.03 for each GB. Watch the traffic of each photo, look at the `Referer`, and give such photos the small size only. A request without `Referer` is normal, so never refuse on that alone.

**Illegal pictures.** Everybody who takes photos from strangers gets them. Before `ready`, compare the photo with lists of known ones, by a hash that survives resizing. Keep a way for anyone to report a photo, a person who answers, and the urgent delete above. A photo that was removed for this reason leaves its SHA-256 in a small table of blocked files, and the first request looks there before it signs an address.

## Worked example: a photo on the evening news

At 20:00 a news site links to one of Mia's photos. **20,000 people a second** open the link, more than all other visitors together. The medium and the large size were never asked for before.

**The first second.** The edges ask the shield, and the shield asks once for each variant. `medium.webp`, `large.webp` and `medium.jpg` are missing. All three requests go to the same maker, take three of its six places and about 1.2 seconds of computing together. For half a second, people see the placeholder.

**Then the pictures are the easy part.** At 155 KB, 20,000 a second are 25 Gbit/s, almost three times our normal peak, and all of it is the CDN's. Our image servers get three questions in half an hour.

**What breaks is the page data.** Each view also asks `GET /v1/photos/{id}`, in all 33,900 a second with the normal peak. Our 15 servers do 22,500. The small, cheap answer that nobody had thought about would stop uploads and deletes for everybody. This is why it says `max-age=30`: the edge now answers, and we get a handful of questions in half a minute. **A hot photo makes every request around it hot too.** [Hot spots](https://sanoy24.github.io/system-design-academy-site/hot-spots/index.md) has more on this.

**At 20:40 somebody notices** that the photo shows a house number. Mia presses "urgent delete".

| Time | What happens |
|---|---|
| 20:40:00 | The row says `deleted`, and Mia gets 204 |
| 20:40:01 | The worker has destroyed the files and calls the purge |
| 20:40:06 | The edges are empty, and all ask again |
| Until 20:40:30 | An image server that still remembers `ready` finds no file, asks a maker, and the maker reads the primary: refused |
| 20:41:00 | The page data is old at every edge. New visitors see "deleted" |
| 20:55 | The second pass finds nothing |
| 21:11 | The last copy in a browser needs our permission, and does not get it |

**Now a surprise.** Interest does not end with the photo. 20,000 people a second still ask, and each gets a refusal. If the CDN does not keep it, all of them reach our 6 image servers, which can do 9,000. **A deleted photo would do what the existing one could not.** This is why the refusal has `max-age=60`, and why you must check that your CDN honours it for the code you send.

**What did it cost?** 48 million views in 40 minutes, at 155 KB each, are 6,900 GB. At $0.03 that is $208, and $48 for the requests.

**What would have broken it?** Making everything on demand without joining requests: 20,000 requests for `medium` in the first second, 6,600 seconds of computing, on 72 places. Or `max-age=31536000`, as is usual for files that never change: then people would see the house number in their browser until next year.

## Extend the design

### What if a photo is only for some people?

Now the link alone must not be enough. Two things change.

*Who checks?* The edge must, or each view comes to us. The page data, which checks who is asking, gives out addresses with a signature and an end: `/p/{id}/medium.webp?until=1798362000&sig=...`. CDNs can [check such signatures at the edge](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/PrivateContent.html). The signature must not be part of the cache key, or each person has a copy of their own.

*What may be kept?* The answer to a browser becomes `private`, and the CDN keeps the shared copy under its own rule.

What it does not give: an address can be passed on until it ends. Take 10 minutes. And remove the page data from the shared cache, since it now depends on who asks.

### What if we want AVIF too?

By the measurement above, AVIF would save about 36 to 41% of the bytes of WebP. On $36,000 a month that looks like $13,000. Three things reduce it.

Making takes two to three times as long, so do not make a visitor wait for it. Give `webp` at the first request, and make the AVIF afterwards for photos with, say, over 1,000 views. In `when.py`, 1% of the photos have 62% of the views.

The address stays honest: the page data says for each photo which formats exist, and the page writes one more `<source>`.

And measure on phones before you celebrate. Meta tried AVIF in 2021 and saw [about 30% smaller files, and pictures that loaded slower overall](https://aomedia.org/docs/ICIP-2024-Adopting-Modern-Image-Codecs-at-Scale.pdf), because decoding on the phones took 141 ms in place of 43. Phones have become faster since. The lesson has not changed: **measure until the picture is on the screen, not until the file has arrived.**

### What if a photo may be edited?

Never change the bytes behind an address. Mia cuts the photo, and the browser uploads a new original, with a new id. The page then points to the new id, and the old photo is deleted as always. With the same address, for half an hour some people would see the old one, some the new one, and one unlucky person a new medium beside an old thumb.

## Other designs you will meet

**The server takes the upload.** The browser sends the photo to the API as a form, and the server passes it on. It is easy to understand, and right for small files and small sites. Here it means 1.7 Gbit/s through our machines twice, and an upload dies with each release.

**A function for each upload.** The object store sends an event, and a small program that somebody else runs makes the sizes. No servers, and a price for each photo. It fits our upload half well. Two details are often missing in the drawing: events can come twice or late, so the work must be repeatable, and a photo whose event is lost needs somebody who notices. Our job in the same transaction as the state cannot be lost.

**A message broker between API and makers.** Right when several systems want to hear of each photo, for example search, moderation and statistics. For one listener and 23 messages a second it adds a system, and the question what to do when the row is stored and the message is not. The [outbox](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md) answers it, and our table is one.

**Object storage directly behind the CDN.** No image servers, and the cheapest design by far. A deleted photo is refused as soon as its file is gone and the copies have ended. But story 1 becomes a public photo that nobody knows of. It is good when deleting is a wish and not a promise, as with product pictures.

**Everything computed at the edge.** The CDN keeps the original and resizes at each location. It is comfortable, and the least code. You pay for each change of size, and the original leaves your store.

**A year in the cache, with a hash in the address.** The best design for files of your own program, where [an old copy is never wrong](https://sanoy24.github.io/system-design-academy-site/cdn-multilayer/index.md#purging-and-versioned-urls). For photos of people it makes deleting impossible.

**Sizes in the database.** Pictures as rows make deleting a transaction, with none of our races. But 45 KB for each photo would be 33 TB in the first year, on the most expensive disks we have, and in every backup.

## Questions a reviewer will ask

<details><summary>Why do you keep the original at all? The large size is enough for the page.</summary>

It is the largest line of the bill after a year, so ask it seriously. An original has 3 MB, a `large.webp` 0.4. Throwing originals away would make the storage 7 times smaller. But then a better format in five years starts from a picture that has already lost detail, larger screens get nothing, and a bug in a maker damages the only copy. And "we keep your photos" is what many people believe they get. If the product is a chat where photos are looked at for a day, throw the originals away. In a photo archive never. The cold class makes the honest way affordable.
</details>

<details><summary>Why not simply purge the CDN on each delete? Why the short lifetime?</summary>

A purge is a message, and a message can be lost, late, or overtaken by an answer that is already travelling. It also ends at the CDN and never reaches browsers. The lifetime needs nothing from us at the moment of the delete. It holds when the worker, the network and the CDN's interface are all broken. So the lifetime is the promise, and the purge makes it faster.
</details>

<details><summary>286 of 1,000 requests come to your servers. Is that not a bad cache?</summary>

It is a deliberate one. Nearly all of them ask "still valid?" and get a few hundred bytes. The large bytes stay at the edge. Lifetimes of a day would bring it to 79, and make deleted photos live for a day. If the servers were a large part of the bill, we would think again. They are 6%.
</details>

<details><summary>Two makers make the same picture. Do you need a lock?</summary>

No. Both read the same original, and write equally good pictures under one key. The last one wins, and nobody can see a difference. A lock would need an owner, an end, and an answer to "what if the owner dies?", all to save 330 ms now and then.
</details>

<details><summary>What if somebody uploads the same photo a thousand times?</summary>

Then a thousand photos exist, each with its own link and its own delete. We could store equal originals once and count the users, as [a block store does](https://sanoy24.github.io/system-design-academy-site/design-file-storage/index.md#hard-decision-3-when-may-bytes-be-destroyed). But that brings the counter, its races and a way to ask "does this photo exist already?". Flickr looked at it and [found its rate of duplicates too low](https://code.flickr.net/2017/01/05/a-year-without-a-byte/). The limit for each person deals with the abuse.
</details>

<details><summary>Why PostgreSQL and not a key-value store?</summary>

The questions are nearly all "one row by its key", so a key-value store would do, and would grow without shards of our own. What we use from PostgreSQL is the transaction over photo and job, the unique `upload_id`, and the queue. With 229 GB a year it fits for two years. A team that already runs DynamoDB or Cassandra well can build the same, with the job written by [change data capture](https://sanoy24.github.io/system-design-academy-site/outbox-sagas/index.md).
</details>

<details><summary>The replica is behind, and Mia sees "not found" right after the upload. What now?</summary>

The page asks for the state right after `complete`. For its own photos, the API reads from the primary, which is [read your own writes](https://sanoy24.github.io/system-design-academy-site/consistency-models/index.md). Strangers read from a replica. They have the link only after Mia has sent it, which takes longer than the replica needs.
</details>

<details><summary>How sure is "within an hour"?</summary>

The largest sum is 51.5 minutes, for caches that follow the rules. It is wrong if a setting of the CDN is wrong, which the test photo finds. It is wrong if a clock or a cache on the way does not count `Age`, for example an old proxy in a company. For that we have the nine minutes that are left, and no guarantee. The two reasons why the sum has an end at all are the check of the row and the refusal to use a replica that is far behind.
</details>

## Trade-offs

| Decision | Instead of | Because | Redesign when |
|---|---|---|---|
| Bytes go straight to object storage | Through the API | 1.7 Gbit/s and long connections stay away | Files must be checked before they are stored |
| Two sizes ahead, the rest on demand | All, or none | A sixth of the cost, and the first friend does not wait | Every photo is opened in every size |
| Variants on demand end after 90 days | Keep them | Keeping costs as much as making after 87 days | Computing or storage changes its price |
| Copies live for 30 minutes | A year, with purges | The promise holds even if we are down | Nobody needs a delete within the hour |
| The row is asked before each answer | The CDN reads the store | One check makes all races invisible | Deleting is only tidying |
| No picture when the database is away | Show it unchecked | The brief puts deleting first | Photos of products, not of people |
| Originals kept, in a cold class | Only the large size | Nobody can make them again | Photos are looked at for a day |

And when is none of this needed? For the pictures of your own site, make all sizes when you publish, give each file a name with a hash, and let the CDN keep them for a year. For a product with a few thousand photos, take stage 1 with object storage. For anything between, look first at a service that resizes for you, and compare its price for your views with `cost.py`.

## In real systems

**Facebook** wrote in 2009 that it [made four sizes of each photo and stored them all](https://engineering.fb.com/2009/04/30/core-infra/needle-in-a-haystack-efficient-storage-of-billions-of-photos/): 15 billion photos, 60 billion files. Four years later a study of its photo caches describes the mix. The store [keeps four commonly requested sizes](https://www.cs.cornell.edu/~qhuang/papers/sosp_fbanalysis.pdf), and servers beside the origin cache make every other size on request. In the same study, 65.5% of the requests were answered by the browser's own cache, 20.0% by the edges, 4.6% by the origin cache, and 9.9% went to the store.

**Facebook, the placeholder.** In 2015 its engineers fitted a preview of a cover photo [into 200 bytes](https://engineering.fb.com/2015/08/06/android/the-technology-behind-preview-photos/), so that it travels with the first answer of the app. The header of a JPEG alone was larger than that. So the app has the header built in, and only the rest is sent.

**Flickr** went from storing its sizes to making them. In 2015 it kept the largest one, usually 2,048 pixels, and wanted to ["create any other moderate or large-sized resizes on-the-fly from this source"](https://code.flickr.net/2015/06/25/real-time-resizing-of-flickr-images-using-gpus/). A usual program needed over 225 ms for one step, so the team used graphics processors and came under 16 ms. Together with better compression this [cut the storage for thumbnails by 65%](https://code.flickr.net/2017/01/05/a-year-without-a-byte/). For old photos it removed only thumbnails of the less popular ones.

**Wikimedia** makes thumbnails on request and keeps them without an end. It once allowed any width. Now there are [eleven standard widths from 20 to 3,840 pixels](https://www.mediawiki.org/wiki/Common_thumbnail_sizes), and direct requests for others are refused. Its engineers noted that fixed steps [raised the hit rate of the CDN](https://phabricator.wikimedia.org/T402792).

**Wolt** went the other way for its new formats: after the overload it makes AVIF and WebP [ahead of time in batches](https://careers.wolt.com/en/blog/tech/enhancing-user-experience-with-advanced-image-formats), and only JPEG on demand, with a shorter lifetime, until the batch has caught up. It has far fewer pictures than views, so nothing is made in vain.

They do not contradict each other. Each asked the question of `when.py` with its own numbers.

## Common mistakes

**`max-age` of a year on photos of people.** It is the right header for a logo. For a photo it is a promise to visitors' browsers that you can never take back.

**Relying on the purge.** It works in the test and on most days. Then a queue is stuck for an afternoon, and nobody finds out, because deleted photos do not complain.

**Asking the store and not the row.** "The file is gone, so it cannot be shown" is true until a late maker puts it back.

**Trusting the name, the type or the size that the browser claims.** Each is typed by a stranger. Look at the bytes, and count the pixels before decoding.

**Dropping the metadata before using it.** First turn the picture, then convert the colours, then drop everything. Otherwise photos lie on their side, or faces turn grey.

**Serving the original "for now".** Every location and every megabyte goes out with it. And addresses that were once public are in the caches and search engines of others.

**Sizes from the address.** `?w=800` looks flexible. A script asks for all widths from 1 to 4,000, and you compute, store and pay.

**One prefix for everything.** The lifecycle rule that should remove the medium sizes cannot tell them from the thumbs, and nobody wants to rename a billion objects.

**Sending the small picture under the tag of the large one.** The next question is answered with 304, and the visitor keeps the blurred picture for as long as the cache lives.

**Counting attempts when they fail.** A file that kills its maker never reports a failure. Count when the job is taken.

## Exercises

### 1. A new size

The product wants a fifth size, `tiny` with 64 pixels, for all photos of the last year: 730 million. Making one costs one read of the original, 100 ms of a core, and one write. Should it be made ahead for all? Use the prices of `when.py`.

<details><summary>Solution</summary>

A write is $0.000005, a read $0.0000004, and 100 ms of a core at $0.0000101 a second about $0.000001. Together $0.0000064, for 730 million photos about **$4,700**. In time: 73 million core seconds, or 9 days on all 96 cores, which are not free.

Two things make it cheaper. Make `tiny` from `thumb.webp`, which has 160 pixels: no large original is read (from the cold class that would cost almost another $70,000), and the work falls to a few milliseconds. And do not make it for photos that nobody opens: put it on demand for the old ones, and ahead only for new ones. Then the cost is spread, and 28% of the photos never need it.
</details>

### 2. Within ten minutes

The law now demands that deleted photos disappear within 10 minutes. Which numbers do you change, and what does it cost?

<details><summary>Solution</summary>

The sum must stay under 600 seconds: 60 for the replica, 30 for the memory, and the rest for `max-age` and `stale-if-error`. For example `max-age=300, stale-if-error=200`, together 590. It is safer to lower the first two as well: refuse a replica that is 20 seconds behind, and take back 40 seconds.

Add `5` to the list of minutes in the last loop of `when.py`. It prints **454** of 1,000 in place of 286. So the image servers get 1.6 times the questions, up to 6,300 a second, and need 9 or 10 machines. That is cheap. The real price is the outage: when our servers are away, pictures now disappear after 3 to 8 minutes and not after 20 to 50.
</details>

### 3. A maker that never dies

In `delete.py`, remove the two lines that yield "maker dies". Predict which answers change from YES to never. Then put them back and turn off `rereads` in the last design. What does the program say, and do you believe it?

<details><summary>Solution</summary>

Without the deaths, reading the row again is enough for the files: "file left in the store" becomes `never` in the third design. The copy at the edge stays, since it has nothing to do with makers.

With the last design set to `(True, False, True)` the program finds nothing either. It is right **about the model**, in which the second pass starts only when nothing is travelling any more. A real clock knows nothing of that. A machine that froze for 20 minutes would store its picture after the second pass. The reading after the store does not need the clock. A proof is as good as its assumptions, so look for them first.
</details>

### 4. A backup for phones

Another product stores photos as a backup. The average photo is opened once in a year, and three quarters never. In `when.py`, set `draw = NormalDist(-1, 1.5)` and `scale = 1`. What would you build?

<details><summary>Solution</summary>

All on demand costs $13 for a million photos in the first year, the mix with 90 days $27, and all at upload still $398. But 552 of 1,000 views wait if nothing is made ahead, against 210 with the mix.

What does a person open in a backup? The list of all photos, as thumbs. If each of 40 thumbs on a screen had to be made from an original of 3 MB, the list would be useless. So make `thumb.webp` ahead for each photo, and everything else on demand. The originals can go to a cold class on the first day. The average over all views hides **which** views wait.
</details>

### 5. The late complaint

A person writes: "I deleted my photo yesterday, and it is still there", with a link to a page of your service. List your checks in order, and what each result would mean.

<details><summary>Solution</summary>

1. **The row.** If it is not `deleted`, the delete never arrived, or a restore has undone it.
2. **Ask the edge from outside**, with an empty cache. A 404 or 410 means that our side is right, and the person sees a page that is still open, or a copy that a browser keeps against the rules.
3. If the edge answers 200, look at `Age` and `Cache-Control`. An `Age` over 3,000 means that the CDN does not follow the rules that you think it does: look for a changed setting.
4. If `Age` is small, an image server has confirmed the picture just now. So it does not see the delete: a replica that hangs, and whose delay is not measured.
5. **Look at the address.** Often it is another photo: the same picture uploaded twice, or a copy on another site.

Then ask why the test photo has not found it. The next complaint should come from your own alarm.
</details>

## Check your understanding

```quiz
? In the simple design the image server gives out any file that is in the store. A photo was deleted, its files destroyed and the edges purged. Three weeks later it is visible again. What happened?
% Debugging
- The purge was lost, and the edge kept its copy for three weeks :: An edge copy ends after 30 minutes, or 50 if the origin is away.
+ A maker that began before the delete stored its variant late :: Yes. The new file lay in the store, and nobody asked the row before giving it out.
- A browser had the picture in its cache and sent it back :: Browsers keep copies for themselves. They never fill our store.
- The lifecycle rule brought the file back :: Such a rule can delete or move objects. It never makes any.
@ delete races

? The edge, the shield and the browser each follow `max-age=1800` and pass on `Age`. How old can a copy in the browser be when it must ask again?
+ 30 minutes since our server last confirmed it :: Yes. Age is passed on, so all three share one lifetime.
- 90 minutes, three times 30 :: That would be true if each cache started a new clock. HTTP caches that send Age do not.
- 30 minutes since the browser itself fetched the picture :: The copy may have been old already when it arrived. The browser must subtract that.
- It depends on when the purge was sent :: A purge reaches the CDN, not the browser.
@ cache lifetime

? Why does the image server send `small.webp` without the ETag of `medium.webp`, when it stands in for it?
% Scenario
- Because an ETag is allowed only on original files :: Any answer may carry one.
- Because two files may never have an ETag at the same address :: They may. The tag tells versions of one address apart.
+ Because a cache would later get 304 and keep the small picture :: Yes. The tag must name what was sent.
- Because the CDN refuses tags on answers under one minute :: No CDN rule of this kind is needed. The lifetime and the tag are independent.
@ fallback

? A file of 20 KB arrives as a PNG and claims 13,000 x 13,000 pixels. When must the maker refuse it?
- After decoding, when the memory shows how large it is :: By then the memory is used. Some of these files at once stop the server.
+ After reading the header and before decoding :: Yes. The header names width and height, and costs a few bytes to read.
- When the upload is announced, from its size in bytes :: 20 KB is a normal size. The bomb is small until it is opened.
- Never, since the presigned address has already checked it :: The store compares length and checksum. It does not look at pixels.
@ safe decoding

? Your variants made on demand end after 90 days. A colleague wants the rule "delete everything that ends in `large.webp`" in the object store. What is wrong?
- Rules can only move objects to a colder class :: They can delete them too.
- The rule would also delete the originals :: Their keys do not end like that.
- Object stores apply rules only once a year :: Rules are checked daily.
+ Rules select by the start of a key :: Yes. That is why such variants need their own prefix from the first day.
@ lifecycle

? Uploads grow by nothing, views grow by nothing, and yet the bill rises by the same amount each month. Which line is it, and what is the first thing to try?
% Design challenge
= The storage of originals. Every month adds 180 TB that must be paid in all later months too, while traffic and computing stay the same. First move originals that are older than 90 days to a colder storage class with fast reads, since they are hardly ever read. Then make sure that variants made on demand really end after 90 days.
! Which cost depends on everything that ever arrived?
@ cost

? The whole database is away. Pictures at the edges are served for 20 to 50 minutes, and then fail. Why is this not a fault of the design?
- Because no CDN can serve old copies for longer :: Many can, for days, if you ask them to.
- Because the pictures are stored in the database :: They are in object storage, which still works.
+ Because nobody can tell which photos were deleted :: Yes. The brief puts deleting before showing. Another product may choose the other way.
- Because the image servers must be started again first :: They run. They refuse on purpose.
@ failure policy

? A CDN charges for each purge. Your team has 60,000 deletes a day and a `max-age` of 30 minutes. What is a sound decision?
% Scenario
+ Purge the urgent ones, and let the lifetime end the others :: Yes. The promise rests on the lifetime. The purge is for people who cannot wait.
- Raise `max-age` to a day, so that fewer purges are needed :: The number of deletes stays the same, and each unpurged copy now lives for a day.
- Purge everything once a night with one call :: Then all edges are empty at once, and a photo may live until the night.
- Drop the check of the row, since the purge has the same effect :: The row is what makes the edge's next question fail. Without it nothing ends.
@ purge

? Why is a job for the makers written in the same transaction as the state `processing`?
= Then either both exist or neither does. If the state were stored first and the server died before adding the job, the photo would say "being prepared" for ever and nobody would work on it. If the job came first, a maker might find a photo that is not yet complete.
! Think of a server that dies between two writes.
@ jobs

? 1% of the photos get 62% of the views, and 28% are never opened. What follows for the sizes?
- Make all sizes for all photos, since popular ones need them :: Popular photos would get them at the first request as well. You would pay for the 99% too.
- Make nothing ahead, since most photos are not worth it :: Then the first friend of nearly every uploader waits for a grey box.
- Make all sizes only for photos of popular people :: You do not know at upload which photo will be popular, and the rest would still need a rule.
+ Two small ones ahead, the others at the first request :: Yes. The small ones are cheap and nearly always wanted, and the large ones are made only for photos that somebody opens.
@ when to make
```

## Summary

- **Bytes go around us.** The browser sends a photo straight to object storage with a presigned URL. Our servers see a wish, a hash and a `complete`, and believe nothing until a **maker** has opened the file.
- **Two sizes ahead, the rest on demand.** Views are spread so unevenly that making everything costs six times as much. Variants made on demand end after 90 days, about when keeping them has cost as much as making them again.
- **A visitor always sees something:** a local file for the uploader, "being prepared", a **placeholder** in the right shape, a stretched small picture, and then the real one.
- **The lifetime is the promise.** 30 minutes, 20 more if our servers fail, and 90 seconds for replicas and memory: 51.5 minutes at the worst. The **purge** only makes it faster.
- **Ask the row before each answer.** Then late makers and lost purges cannot show a deleted photo. Reading the row again and a **second pass** remove what they leave behind.
- **Files from strangers** are counted before they are decoded, turned, converted, and copied without their metadata, in a process that has no rights.
- **Storage is a slope, traffic is a level.** Originals become the largest line in month 11, unless old ones move to a colder class.

Here a photo stood alone, and somebody had to have its link. Now put it into a stream: each person follows 200 others, and wants the newest photos of all of them, in order, the moment the app opens. Do you collect them when the person looks, or write them into 200 lists when somebody posts? And what if that somebody has 50 million followers? That is the [social feed](https://sanoy24.github.io/system-design-academy-site/design-social-feed/index.md). And when the picture starts to move, one upload becomes hundreds of small files in several qualities, which is [video](https://sanoy24.github.io/system-design-academy-site/design-video/index.md).

## Mastery checklist

```checklist
I can explain how an upload reaches object storage without passing my servers, and what is checked when
I can decide which variants to make ahead from the spread of the views, with numbers for cost and waiting
I can say how long a variant made on demand should be kept, and why
I can add up the longest life of a deleted photo over replica, memory, caches and errors
I can describe two races between a delete and work that is already moving, and what closes each
I can name three CDN settings that would silently break the promise
I can write a maker that survives a size bomb, a broken file and a photo that lies on its side
I can show in which month storage becomes the largest cost, and what to change then
I can list the copies that are out of our hands, and say so honestly to users
```
