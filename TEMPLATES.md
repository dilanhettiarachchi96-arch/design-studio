# TEMPLATES

Every template: what it makes, its exact sizes, its variants, the fields it
reads, and one command you can run right now. Full field-by-field schemas live
next to each template (`templates/<id>/data.schema.json`); working samples live in
`examples/<id>/<id>.example.json`.

Common conventions across all templates:

* Text fields accept a plain string **or** `{"si": "…", "en": "…", "ta": "…"}`.
  `lang` selects one; without it, Sinhala wins, then Tamil, then English.
* Image fields accept a path (relative to the **data file**) or an `http(s)` URL.
* `variant` in the data overrides `--variant` on the command line.
* Anything that can't fit is dropped in a documented priority order, and the
  drop is reported in the warnings — text never collides with a logo.

---

## news-og · news-square · news-story

Social/news cards for bulk generation from a CMS. Three aspect ratios, one design
system, five layouts each.

| | |
| --- | --- |
| Sizes | `og` 1200×630 · `square` 1080×1080 · `story` 1080×1920 |
| Formats | PNG (2× device pixels) or JPG |
| Variants | 1 photo-hero · 2 split-panel · 3 news-band · 4 magazine-cover · 5 duotone-impact |
| Fields | `title*` `lang` `kicker` `excerpt` `category` `date` `image` `imageFocal` `credit` `url` `site` `variant` |

```bash
./bin/studio render news-og   --brand news-default --example --out ~/Desktop
./bin/studio batch  news-square --brand news-default --data-folder ./posts --out ./rendered
./bin/studio batch  news-story  --brand news-default --data-folder ./posts --variant 3
```

A 20-image batch measures **~0.9 s per image** on this machine (see the final
report). Long Sinhala headlines shrink to fit and drop the excerpt or kicker
before touching the logo.

---

## thumbnail

YouTube thumbnail with an optional background-removed subject.

| | |
| --- | --- |
| Sizes | `hd` 1280×720 (YouTube's requirement) · `hd2x` 2560×1440 |
| Formats | JPG (**auto-capped at 2 MB**) or PNG |
| Variants | 1 text-left-subject-right · 2 panel-subject-overlap · 3 centre-stack · 4 chapter-card · 5 diagonal-wedge |
| Fields | `title*` `series` `episode` `subtitle` `badge` `stamp` `cta` `image` `imageFocal` `subject` `subjectFit` `site` `variant` |

`subject` is either a ready cutout PNG or `{"cutout": "photos/me.jpg"}` — the
studio removes the background with `rembg` (CPU, ~3–5 s) and caches the result in
`work/cutouts/`.

```bash
./bin/studio render thumbnail --brand coderlanka --example
./bin/studio cutout --in ~/Pictures/me.jpg --out ~/Pictures/me-cutout.png   # pre-cut once, reuse everywhere
```

---

## class-poster

Tuition/class announcement with a schedule table, fee, WhatsApp number and QR.

| | |
| --- | --- |
| Sizes | `a4` 210×297 mm · `a3` 297×420 mm · `social` 1080×1350 |
| Formats | PDF (print-ready, `@page` sized) · PNG/JPG (2×) |
| Fields | `title*` `uiLang` `kicker` `subject` `grade` `teacher` `term` `schedule[]` `fee` `start` `medium` `points[]` `whatsapp` `website` `note` `qr` `qrLabel` `photo` |

`uiLang` (`si`/`en`/`ta`) localises the built-in labels (Day, Time, Fee, Medium,
WhatsApp…). `qr` is `{"text": "https://wa.me/94…"}` and the code is generated
locally (segno) — no third-party QR service.

```bash
./bin/studio render class-poster --brand elms --example --size a4     --format pdf
./bin/studio render class-poster --brand elms --example --size a3     --format pdf
./bin/studio render class-poster --brand elms --example --size social --format png
```

Verified for A4: 594.96 × 841.92 pt, all fonts embedded (script faces as CID
TrueType), no macOS system fonts leaking in.

---

## tute-cover

A4 cover for a theory pack / tutorial, colour-coded by subject so a shelf reads
as a series.

| | |
| --- | --- |
| Sizes | `a4` 210×297 mm |
| Formats | PDF (default) · PNG/JPG |
| Fields | `title*` `subjectKey` `colour` `grade` `degree` `unit` `term` `year` `part` `medium` `teacher` `institute` `website` `qr` |

`subjectKey` (`maths`, `english`, `science`, `ict`, `tamil`, `sinhala`, `web`)
picks the cover colour, or pass an explicit `colour`.

```bash
./bin/studio render tute-cover --brand elms --example --format pdf
```

---

## ad

One data file, three placements, one command.

| | |
| --- | --- |
| Sizes | `square` 1080×1080 · `story` 1080×1920 · `landscape` 1920×1080 |
| Formats | PNG (2×) or JPG |
| Variants | 1 photo-led · 2 product-led · 3 text-only |
| Fields | `headline*` `eyebrow` `sub` `badge` `price` `priceWas` `priceUnit` `cta` `product` `productFit` `background` `whatsapp` `website` `variant` |

```bash
./bin/studio ad --brand elms --example                      # all three sizes
./bin/studio ad --brand elms --data ad.json --sizes square,story
```

---

## wedding-album

Print album from a folder of photos: face-aware crops, auto layouts, bleed.

| | |
| --- | --- |
| Pages | `a4-landscape` (default) · `a4-portrait` · `square30` · `square20` · `us-letter` |
| Output | multi-page PDF + one JPG preview per page |
| Layouts | auto · single · pair · trio · quad · collage |
| Fields | `couple` `title` `date` `venue` `photos[]` `page` `photoLayout` `marginMm` `dedication` `thanksText` `finalPhoto` `footer` |
| Flags | `--photos <dir>` `--bleed <mm>` `--dpi 300` `--no-previews` `--out <dir>` |

Every photo is cropped by `src/helpers/facecrop.py` to the exact pixel size its
slot needs at the target DPI: YuNet finds faces, the crop keeps them inside a
safe band with headroom for hair and shoulders, and a photo with no detected face
falls back to a documented centre-top crop that is counted in the report.

```bash
./bin/studio album --brand wedding-default --photos ~/Pictures/wedding --bleed 3
./bin/studio album --brand wedding-default --data album.json --dpi 300 --out ~/albums/nimesha
```

Page geometry verified: `--bleed 3` on A4 landscape produces a 303 × 215.9 mm
sheet (297 × 210 trim + 3 mm on each edge), fonts embedded, every photo present.

---

## youtube-kit — video compositions (Remotion)

Six real compositions in `design/video/`, rendered by `studio video`. They read
the same `brands/<id>/brand.json` as the stills, so a channel's intro, lower third
and thumbnails agree. Remotion 4.0.545 is reused from the shared vendor copy (no
install, no browser or ffmpeg download).

| Composition | Default | Vertical | Alpha | What it is |
| --- | --- | --- | --- | --- |
| `Intro` | 4 s | yes | — | Logo reveal, channel name, tagline, wipe rule |
| `Outro` | 7 s | yes | — | Thank-you, handle, schedule, next-video slot, countdown |
| `LowerThird` | 6 s | yes | **yes** | Name + role panel for overlaying other footage |
| `Subscribe` | 3 s | yes | **yes** | Subscribe pill with an animated SVG bell |
| `EndScreen` | 20 s | — | — | YouTube end-screen safe areas + countdown bar |
| `ChapterCard` | 3.4 s | yes | — | Lesson number, subject chip, auto-fitted title |

```bash
./bin/studio video list
./bin/studio video ChapterCard --brand coderlanka --example
./bin/studio video ChapterCard --brand coderlanka --example --vertical --fps 60
./bin/studio video LowerThird  --brand elms --data lt.json --transparent   # ProRes 4444, real alpha
./bin/studio video EndScreen   --brand coderlanka --data end.json --duration 20
./bin/studio video preview Subscribe --brand coderlanka --example --at 0.6  # one still, opens it
```

Fields (all localisable as `{"si": …}`; `lang` picks one):

| Composition | Fields |
| --- | --- |
| Intro | `channel` `tagline` `durationSec` |
| Outro | `title` `handle` `nextTitle` `schedule` `showNextSlot` |
| LowerThird | `name` `role` `corner` (`bottom-left`/`bottom-right`) |
| Subscribe | `label` `handle` |
| EndScreen | `thanks` `nextVideoLabel` `bestVideoLabel` `subscribeLabel` `handle` `countdown` |
| ChapterCard | `title` `number` `subject` `index` `count` |

Example data: `examples/video-*.json`. Motion tokens live in
`video/src/lib/motion.ts`; type and spacing in `video/src/lib/tokens.ts`.

Design rules enforced in code:

* **No overshoot.** Springs are damped above critical, so a logo settles without
  ringing — the usual source of "jittery" keyframes.
* **Fit before the first frame.** `fitSize()` picks the title size from the string,
  the box and the script's average glyph advance (Latin 0.50 em, Sinhala 0.56,
  Tamil 0.62), then the block is clamped to 2–4 lines. Nothing measures the DOM
  per frame, so nothing reflows mid-render.
* **Duration follows content.** A long Sinhala lesson title holds longer
  (`holdForTitle()`), within the range printed in `compositions.manifest.json`.
* **Alpha is real.** `--transparent` renders ProRes 4444 with a `yuva444p10le`
  frame (verified with ffprobe and an extracted frame), not a black background.

---

## News sets (`studio news` / `studio news-batch`)

The CMS-facing commands. One article in, three JPGs out, named by your id.

| Output | Size | Notes |
| --- | --- | --- |
| `<id>.og.jpg` | 1200×630 | Link previews; re-encoded to stay under ~300 KB |
| `<id>.square.jpg` | 1080×1080 | Feed posts |
| `<id>.story.jpg` | 1080×1920 | Stories / status |
| `results.jsonl` | — | Per-article status, paths, warnings (batch only) |

```bash
./bin/studio news --brand serendib-journal --id edu-2026-11-24 \
  --title "අධ්‍යාපන ක්‍රමයේ නව ප්‍රතිසංස්කරණය" --lang si --category "අධ්‍යාපනය" \
  --date 2026-11-24 --image https://cdn.example.lk/edu.jpg --out-dir ./cards

./bin/studio news-batch --brand worldview --input articles.jsonl --out-dir ./cards --concurrency 2
```

* **No photo is fine.** A missing/failed image produces a designed typographic
  card: three styles, chosen deterministically from the id (stable across runs).
* **Remote images are hardened**: http(s) only, private/loopback/link-local
  addresses refused (and re-checked on each redirect), 10 MB cap enforced while
  streaming, magic-number sniffing so an HTML error page is rejected, temp file
  deleted after the run.
* **Batches resume.** Ids whose three files already exist are reported `resumed`
  and skipped; a failing article is recorded and the batch continues.
* Pipeline wiring, brand ids per site, the upload contract and `og:image` tags:
  `INTEGRATION-NEWS.md`.

---

## youtube-kit (specs archive)

`templates/youtube-kit/compositions.json` remains as the original written spec —
handy as a design brief. The renderable implementations above supersede it; the
`studio video` commands do not read it.

```bash
cat templates/youtube-kit/compositions.json    # element-level spec
cat templates/youtube-kit/README.md            # element contract + safe areas
```
