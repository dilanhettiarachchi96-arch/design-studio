# BRANDS

A brand kit is one folder. Adding a site, class or channel needs nothing else —
templates, thumbnails, posters and the motion kit all read the same file.

```
brands/<id>/
  brand.json        colours, fonts, languages, contact, style
  logo.svg          the mark (or a full lockup — see logoMode)
  logo-light.svg    the variant for dark backgrounds and photo overlays
```

`<id>` must match the folder name: lowercase letters, digits and dashes.

## Start a new kit

```bash
cd design/brands
mkdir mysite && cp elms/brand.json mysite/brand.json
cp elms/logo.svg elms/logo-light.svg mysite/     # replace with the real logo later
$EDITOR mysite/brand.json
cd .. && ./bin/studio doctor                     # validates every kit
```

## The file

```json
{
  "id": "mysite",
  "displayName": "My Site",
  "shortName": "MS",
  "tagline": "News · Sinhala & English",
  "logo": "logo.svg",
  "logoLight": "logo-light.svg",
  "logoMode": "mark+text",
  "colors": {
    "primary": "#C8103A",
    "secondary": "#F5C200",
    "bg": "#FFFFFF",
    "text": "#0E1116",
    "accent": "#0B5FFF",
    "onPrimary": "#FFFFFF"
  },
  "fonts": {
    "heading": "Noto Sans Sinhala",
    "body": "Noto Sans Sinhala",
    "latin": "Inter",
    "display": "Archivo Black",
    "mono": "JetBrains Mono"
  },
  "languages": ["si", "en", "ta"],
  "contact": { "whatsapp": "076 19 35 808", "website": "", "facebook": "" },
  "style": { "radius": 16, "shadow": "soft", "overlay": "dark-gradient" }
}
```

| Field | Notes |
| --- | --- |
| `colors.primary` | The one colour people remember. Buttons, chips, bands, rules. |
| `colors.secondary` | Accent for highlights (kickers, price, progress). Works as a fill, not as body text. |
| `colors.bg` / `text` | The paper and its ink. Must pass 4.5:1 — `studio doctor` warns if not. |
| `colors.accent` | Rare, urgent use: badges, "new" pills. |
| `colors.onPrimary` | Text/icons placed on `primary`. Checked for contrast. |
| `fonts.*` | **Must** be families listed in `assets/fonts/manifest.json`, otherwise the kit fails to load with the available list printed. |
| `logoMode` | `mark+text` renders `displayName` as HTML beside the mark (best for Sinhala/Tamil wordmarks and for swapping logos). `lockup` treats `logo.svg` as a complete wordmark image. |
| `languages` | Documented order of preference; templates pick per string. |
| `style.radius` | Corner radius token (`px`) used by cards, chips and panels. |
| `style.shadow` | `none` \| `soft` \| `medium` \| `strong`. |
| `style.overlay` | Default photo scrim: `none` \| `dark-gradient` \| `side-scrim` \| `vignette`. Templates still raise it when a photo is bright. |

## Rules

1. **Never hardcode brand values in a template.** Templates use the CSS custom
   properties `--brand-primary`, `--brand-secondary`, `--brand-bg`,
   `--brand-text`, `--brand-accent`, `--on-primary`, `--brand-radius`,
   `--font-heading`, `--font-body`, `--font-latin`, `--font-display`.
2. **Logos:** a square SVG mark works best (it is placed in a rounded tile). A
   full lockup is fine — set `logoMode: "lockup"` so templates stop adding the
   wordmark. Provide `logo-light.svg` for photo overlays and dark brands.
3. **Fonts must be bundled.** Adding a family means dropping the `.ttf` in
   `assets/fonts/`, adding it to `manifest.json` **and** to `fonts.css`, then
   using its family name here. Bundling keeps Sinhala/Tamil shaping identical on
   every machine, which is the whole point.
4. **Contrast is a warning, not a wall.** `studio doctor` reports kits whose
   text-on-background or on-primary contrast is below 4.5:1 and still renders —
   the designer decides, but the numbers are on screen.

## Add a font family (three edits)

```bash
cd design
cp ~/Downloads/NewsDisplay-VF.ttf assets/fonts/
# 1. assets/fonts/manifest.json → add a family entry (file, weights, scripts, licence)
# 2. assets/fonts/fonts.css     → add the @font-face block(s)
# 3. brands/<id>/brand.json     → reference the family in fonts.heading/body/...
./bin/studio doctor             # confirms the family resolves and the file exists
```

## Starter kits shipped

| id | For | Notes |
| --- | --- | --- |
| `elms` | Maths / English / Web Development classes | Blue + amber, Sinhala-first, Archivo Black display |
| `news-default` | News sites (generic placeholder) | Newsprint red, ready for bulk social cards in three languages |
| `coderlanka` | Developer channel (stills **and** video) | Dark theme (cyan on near-black), Lexend headings |
| `wedding-default` | Albums and invitations | Champagne gold on warm paper, restrained serif (Abhaya Libre) |
| `serendib-journal` | Editorial news site | Crimson on warm paper, Lora serif headlines, gold accents |
| `worldview` | International news site | Institutional blue, IBM Plex Sans, side-scrim overlay |
| `lanka-ledger` | Business / markets site | Deep green with gold, Lexend headings |

All of them are placeholders by design: replace each `logo.svg` with the real mark
and adjust colours — nothing else needs to change. Adding a site to a news
pipeline is one folder plus `brand.json` (see `INTEGRATION-NEWS.md` §2).
