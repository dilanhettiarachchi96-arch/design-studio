# Design Studio

A local design engine: **HTML/CSS templates + a brand kit + JSON
data**, rendered by Playwright driving the Chrome you already have. No Adobe, no
cloud service, no per-seat licence. It produces social cards, thumbnails, class
posters, tutorial covers, ad sets and print-ready wedding albums.

```
data JSON  +  brand kit  ──▶  template (HTML/CSS/JS)  ──▶  Playwright + Chrome  ──▶  PNG / JPG / PDF
                                                                    │
                                                    audit: fonts applied, nothing overflowed,
                                                           contrast measured, image paths resolved
```

## Install

```bash
cd design
npm install                     # playwright-core only (~13 MB); no browser download
npx playwright install chromium # NOT needed — the studio uses /Applications/Google Chrome.app
```

Cutouts reuse a shared `rembg` venv (with `u2net.onnx`); FFmpeg, ImageMagick and
Poppler are used when present.
Sinhala, Tamil and Latin faces are bundled in `assets/fonts/` (all OFL-1.1).

## Use

```bash
./bin/studio list                    # templates, sizes, variants, brands
./bin/studio doctor                  # disk, fonts, Chrome, python deps, schemas, uv cache
./bin/studio render news-og --brand news-default --example --out ~/Desktop
./bin/studio preview news-story --brand coderlanka   # live preview in your browser
./bin/studio batch  news-square --brand news-default --data-folder ./posts
./bin/studio ad     --brand elms    --example --sizes square,story
./bin/studio album  --brand wedding-default --photos ~/Pictures/wedding --bleed 3
./bin/studio news   --brand serendib-journal --title "පුවත" --image photo.jpg --out-dir ./cards
./bin/studio news-batch --brand serendib-journal --input articles.jsonl --out-dir ./cards
./bin/studio video list
./bin/studio video ChapterCard --brand coderlanka --example --vertical
./bin/studio video LowerThird  --brand elms --data lt.json --transparent   # ProRes 4444 + alpha
./bin/studio cutout --in photo.jpg  --out photo.png
./bin/studio clean  --dry-run        # what the studio's caches are using
```

`studio help` prints every command and flag. `AGENT-GUIDE.md` is the one-page
version for other agents; `TEMPLATES.md` documents every template's fields;
`BRANDS.md` shows how to add a brand kit; `worker/README.md` covers the
share-image worker for a news site.

## Video (Remotion)

`design/video/` holds six compositions (intro, outro, lower-third, subscribe,
end-screen, chapter card) built with **Remotion 4.0.545 from a vendored copy** —
its `node_modules` is symlinked, so nothing is installed twice and no browser or
ffmpeg is downloaded (Chrome is passed explicitly and Remotion's own compositor
ships inside the vendored copy).

```
design/video/
  src/lib/         tokens.ts · motion.ts · brand.ts (browser) · brand-node.ts (loader)
  src/components/  Stage · Logo · ScriptText · Chip · Rule · ProgressBar (+ fitSize)
  src/compositions/ Intro · Outro · LowerThird · Subscribe · EndScreen · ChapterCard
  render.mjs       bundle → selectComposition → renderMedia (h264 / ProRes 4444)
  compositions.manifest.json   the single source of truth for `studio video list`
```

The webpack bundle is ~250 MB, so the harness **deletes it after each render**
unless `--keep-bundle` is passed; the next render rebuilds it in ~20 s. That is a
deliberate trade on a machine with a 2.5 GB floor.

## Disk

The studio itself is small: **fonts 7 MB · node_modules 40 MB · model 0.2 MB**
(plus ~75 MB for OpenCV inside the shared `rembg` venv, ~120 KB for `segno`).
Renders go to `~/studio-output/` (change `outputRoot` in `config.json`).

Every command that writes checks free space first and **stops below
`disk.hardFloorGB` (2.5 GB)** with a message saying nothing was written. Warnings
appear below `warnBelowGB` (3.5 GB).

Two safe reclaims if you approach the floor:

```bash
uv cache prune           # the uv download cache in ~/.cache/uv
rm -rf design/work/*     # crop/QR/cutout caches; they rebuild on demand
```

## How a render is verified

A render is not "done" because a file appeared. Before the file is kept:

| Check | What it catches |
| --- | --- |
| `window.__STUDIO_READY__` + error channel | template threw, data missing a required field |
| font probe (sample string vs monospace width) | a Sinhala/Tamil face that silently fell back |
| text-escape audit | headline clipped by the canvas edge |
| `[data-fit]` audit | text overflowing its own box |
| readability probe | white type on a bright photo, with an automatic scrim |
| HTTP ≥ 400 / request-failed listener | a missing image, font or logo |
| JPG byte budget | thumbnails over YouTube's 2 MB limit (auto re-encode) |

`STUDIO_TRACE=1` adds the decisions the template made (chosen headline size,
overlay alpha, measured contrast) to the warnings.

## Layout

```
design/
  config.json          outputRoot, disk floors, chrome, python, video paths
  bin/studio           CLI entry point (Node 22+ runs the TypeScript directly)
  assets/              tokens.css · studio.js · news-core.css · news-render.js · fonts/ · models/
  brands/<id>/         brand.json + logo.svg + logo-light.svg
  templates/<id>/      template.html · style.css · template.json · data.schema.json [+ variants]
  examples/<id>/       working sample data for every template
  schemas/             brand.schema.json (design data schemas live with each template)
  src/                 cli.ts · render.ts · server.ts · brand.ts · album.ts · validate.ts · pdfinfo.ts
  src/helpers/         facecrop.py (YuNet) · removebg.py (rembg) · qr.py (segno)
  tests/               self-test scripts (see tests/README.md)
```

## Notes on choices

* **Chrome, not a bundled Chromium.** One less 150 MB download, and the PDF path
  is Skia's, which is what a print shop expects. `config.json → render.chromiumChannel`
  is the fallback if Chrome is ever missing.
* **A local HTTP server, not `file://`.** Templates fetch their brand kit and
  data, and `@font-face` over `file://` is unreliable in Chromium. The server
  binds to 127.0.0.1, serves GET/HEAD only, confines every path to its root, and
  exposes design data through one-shot tokens instead of file paths.
* **Static script fonts for print.** Variable fonts are embedded by Chrome as
  Type 3 glyph procedures; the static Regular/Bold faces of Noto Sans/Serif
  Sinhala and Noto Sans Tamil embed as CID TrueType, so print PDFs stay small,
  searchable and text-extractable. Variable faces are still used for every other
  weight in raster output.
* **No secrets, no machine paths in code.** Paths live in `config.json`; brands,
  templates and data never contain absolute paths.

## License

MIT — see [LICENSE](LICENSE). Bundled fonts in `assets/fonts/` are SIL Open Font
License 1.1 (see `LICENSES.md`); example brands and their demo prices, phone
numbers and claims are fictional placeholders, not real offers.
