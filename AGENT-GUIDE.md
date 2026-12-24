# AGENT-GUIDE — read this first (60 seconds)

You are an agent that needs a finished image, PDF or video clip. Do not write
HTML or React. Call the studio. Everything below is tested.

## 1. The commands you will actually use

```bash
cd design-studio

# --- stills -----------------------------------------------------------------
# a single design from your data file
./bin/studio render news-og --brand news-default --data /abs/path/post.json --out /abs/path/out

# many at once (one JSON per design in a folder)
./bin/studio batch news-square --brand news-default --data-folder /abs/path/posts

# an ad set: one data file → square + story + landscape
./bin/studio ad --brand elms --data /abs/path/ad.json

# a wedding album: a folder of photos + album.json → print PDF + page previews
./bin/studio album --brand wedding-default --photos /abs/path/photos --data /abs/path/album.json --bleed 3

# --- news sites (this is the one CMS pipelines use) -------------------------
# one article → og.jpg + square.jpg + story.jpg, in one run
./bin/studio news --brand serendib-journal --id my-article \
  --title "පුවතේ මාතෘකාව" --image /abs/path/photo.jpg --lang si --category "පුවත්" --out-dir /abs/path/cards

# hundreds of articles from JSONL, with resume
./bin/studio news-batch --brand serendib-journal --input /abs/path/articles.jsonl --out-dir /abs/path/cards

# --- video (Remotion, same brand kits) --------------------------------------
./bin/studio video list                                   # the six compositions
./bin/studio video ChapterCard --brand coderlanka --example --vertical
./bin/studio video LowerThird --brand elms --data /abs/path/lt.json --transparent   # ProRes 4444 + alpha
./bin/studio video preview Subscribe --brand coderlanka --example --at 0.6          # one still, opens it
```

Add `--example` instead of `--data` to render the built-in sample.
`./bin/studio list` prints templates, sizes, variants and brands;
`./bin/studio doctor` tells you if anything is broken; `./bin/studio clean`
drops the studio's own caches and reports the space freed (useful when the disk
guard refuses a render).

## 2. Rules that keep you out of trouble

| Rule | Why |
| --- | --- |
| Pass **absolute paths** | Relative paths work, but `..` is refused by design |
| Put photos next to your data file, or use absolute paths | Data's relative image paths resolve against the **data file's** folder |
| One design = one JSON file | `batch` sorts by filename and renders each |
| Text fields accept `"…"` or `{"si":"…","en":"…","ta":"…"}` | Sinhala, Tamil and English are first-class; `lang` picks one |
| Never edit `brands/` or `templates/` to change one design | Use data fields. Add a brand only when a *new site* needs new colours |
| Output goes to `~/studio-output/<template>/` unless you pass `--out` | Nothing is written inside template folders, ever |
| Remote images: public http(s) only, ≤10 MB | Private/loopback addresses are refused (SSRF guard); the article falls back to a typographic card |
| Read the `!` warnings | They name real problems: missing image, clipped text, contrast |
| Video: `--transparent` only on LowerThird/Subscribe; EndScreen is landscape-only | The manifest lists what each composition supports |

## 3. Minimal data examples

Post card (`news-og`, `news-square`, `news-story`):

```json
{
  "title": { "si": "ශ්‍රී ලංකාවේ නව අධ්‍යාපන ප්‍රතිසංස්කරණය", "en": "New education reforms" },
  "lang": "si",
  "category": "අධ්‍යාපනය",
  "date": "2026-11-24",
  "image": "photos/classroom.jpg",
  "imageFocal": [0.5, 0.4]
}
```

Thumbnail (`thumbnail`) — a cutout subject is generated for you:

```json
{
  "title": { "si": "ප්‍රතිශත ගණනය තත්පර 10කින්" },
  "series": "O/L ගණිතය",
  "episode": 12,
  "image": "photos/background.jpg",
  "subject": { "cutout": "photos/me.jpg" },
  "variant": 1
}
```

Class poster (`class-poster`) — QR is generated from a string:

```json
{
  "title": "2027 O/L ගණිත පන්ති",
  "subject": "ගණිතය", "grade": "10–11 ශ්‍රේණි", "teacher": "එම්. දිසානයක",
  "schedule": [{ "day": "සෙනසුරාදා", "time": "ප.ව. 3.30", "place": "මහනුවර" }],
  "fee": "මසකට රු. 2,500",
  "whatsapp": "076 19 35 808",
  "qr": { "text": "https://wa.me/94761935808" }
}
```

Ad (`ad`) — `studio ad` renders all three placements from one file:

```json
{ "headline": "වෙබ් ඩිවලොප්මන්ට් පාඨමාලාව", "price": "රු. 18,500", "priceWas": "රු. 31,000",
  "cta": "දැන් ලබා ගන්න", "product": "photos/laptop.jpg", "whatsapp": "076 19 35 808" }
```

Album (`wedding-album`) — photos come from `--photos` or the `photos` array:

```json
{ "couple": "නිමේෂා & කසුන්", "date": "2026-08-14", "venue": "මහනුවර",
  "page": "a4-landscape", "photoLayout": "auto", "dedication": "ආදරයෙන්." }
```

Every field for every template: `TEMPLATES.md`. Full working samples:
`examples/<template>/<template>.example.json`.

## 4. Output contract

* Prints one line per design: `path WIDTHxHEIGHTpx FORMAT — size in ms`
* Warnings start with `!`; `✗` means nothing was written for that item
* Exit code 0 = all rendered, 1 = something failed
* `--json` on `render` and `list` gives machine-readable output
* Never overwrites: pass `--force` (or the studio picks a `-2` filename)

## 5. If the studio says no

| Message | Do this |
| --- | --- |
| `only X GB free … stopped` | Tell your human; do not delete files yourself |
| `script font(s) did not load` | Run `./bin/studio doctor` — fonts or brand font names are wrong |
| `data file … does not match … data.schema.json` | Compare with the template's example JSON |
| `image not found: …` | Relative paths resolve from the **data file's** folder |
| `template "youtube-kit" is a motion spec` | That kit is data for Remotion, not a still template |
| `refusing to overwrite` | Pass `--force`, or let the studio auto-name |
