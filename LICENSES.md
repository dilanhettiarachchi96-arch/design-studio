# LICENSES.md — Design Studio asset licensing log

**Rule (AD2 master plan):** every font, texture, icon, stock photo or model that enters this project must be **OFL / CC0 / Pexels / Unsplash**-licensed (or equivalent licence permitting commercial use without attribution obligations we can't meet). No cracked or unlicensed material, ever. Every row gets logged here with its source.

Last updated: 2026-12-08 (AD2 Ph2 — premium font pack, 12 families added)

---

## Fonts — all SIL Open Font License 1.1 (OFL-1.1)

OFL permits commercial use, embedding in documents/designs, and redistribution; fonts may not be sold by themselves and modified versions may not use the Reserved Font Name(s). Licence texts travel with the files:

- Pre-existing families: `assets/fonts/<family>-OFL.txt`
- Ph2 additions (Google Fonts): `assets/fonts/GFL-<dir>-OFL.txt`

### Core set (pre-existing)

| Family | File(s) | Scripts | Source | Note |
|---|---|---|---|---|
| Noto Sans Sinhala | NotoSansSinhala-VF.ttf (+Regular/Bold statics) | si, latin | google/fonts — ofl/notosanssinhala | Sinhala body workhorse |
| Noto Serif Sinhala | NotoSerifSinhala-VF.ttf (+Regular/Bold statics) | si, latin | google/fonts — ofl/notoserifsinhala | Sinhala serif |
| Noto Sans Tamil | NotoSansTamil-VF.ttf (+Regular/Bold statics) | ta, latin | google/fonts — ofl/notosanstamil | Tamil |
| Abhaya Libre | AbhayaLibre-Regular.ttf, AbhayaLibre-Bold.ttf | si, latin | google/fonts — ofl/abhayalibre | Sinhala-designed serif (statics only) |
| Inter | Inter-VF.ttf | latin | google/fonts — ofl/inter | UI/body |
| IBM Plex Sans | IBMPlexSans-VF.ttf | latin | google/fonts — ofl/ibmplexsans | body |
| Lexend | Lexend-VF.ttf | latin | reused from a shared OFL font cache (upstream: google/fonts ofl/lexend) | readable body |
| Lora | Lora-VF.ttf | latin | reused from a shared OFL font cache (upstream: google/fonts ofl/lora) | serif body |
| JetBrains Mono | JetBrainsMono-VF.ttf | latin | reused from a shared OFL font cache (upstream: google/fonts ofl/jetbrainsmono) | code/data |
| Fredoka | Fredoka-VF.ttf | latin | reused from a shared OFL font cache (upstream: google/fonts ofl/fredoka) | friendly display |
| Archivo Black | ArchivoBlack.ttf | latin | reused from a shared OFL font cache (upstream: google/fonts ofl/archivoblack) | heavy display |
| Noto Color Emoji | NotoColorEmoji.ttf | emoji | reused from a shared OFL font cache (not copied; served via extraFontDirs) | emoji |

### Ph2 premium set (added 2026-12-08, all from google/fonts main)

| Family | File | Scripts | Source dir | Use |
|---|---|---|---|---|
| Playfair Display | PlayfairDisplay-VF.ttf | latin | ofl/playfairdisplay | luxury serif display |
| Montserrat | Montserrat-VF.ttf | latin | ofl/montserrat | geometric sans workhorse |
| Poppins | Poppins-Regular.ttf, Poppins-Bold.ttf | latin | ofl/poppins | friendly geometric (statics only upstream) |
| Bebas Neue | BebasNeue-Regular.ttf | latin | ofl/bebasneue | condensed poster caps |
| Anton | Anton-Regular.ttf | latin | ofl/anton | heavy impact display |
| Fraunces | Fraunces-VF.ttf | latin | ofl/fraunces | soft modern serif |
| Space Grotesk | SpaceGrotesk-VF.ttf | latin | ofl/spacegrotesk | techy grotesk |
| Sora | Sora-VF.ttf | latin | ofl/sora | tech clean |
| Manrope | Manrope-VF.ttf | latin | ofl/manrope | modern sans body |
| Oswald | Oswald-VF.ttf | latin | ofl/oswald | condensed sans |
| Yaldevi | Yaldevi-VF.ttf | si, latin | ofl/yaldevi | Sinhala display sans |
| Gemunu Libre | GemunuLibre-VF.ttf | si, latin | ofl/gemunulibre | Sinhala display |
| Bodoni Moda | BodoniModa-VF.ttf | latin | ofl/bodonimoda | fashion/luxury serif |

**Total: 24 families** (manifest: `assets/fonts/manifest.json`; CSS: `assets/fonts/fonts.css`).

---

## Placeholder sections (fill as Ph3+ add assets)

### Icons / elements
| Asset | Count | License | Source |
|---|---|---|---|
| (Ph3 procedural SVG elements) | — | CC0 (drawn in-house, no third-party license) | generated — see docs |

### Stock photos / textures
| Asset | Count | License | Source |
|---|---|---|---|
| — none yet (Ph4) — | | | Pexels / Unsplash only |

### Test inputs (Ph1 hard-case sheet — internal QA only, never shipped to clients)
| File | Subject | License | Source |
|---|---|---|---|
| 01-fries.jpg | fries | CC0 | commons.wikimedia.org/wiki/File:BK-French-Fries.jpg |
| 02-lettuce.jpg | lettuce | CC BY 3.0 → attribution | commons.wikimedia.org/wiki/File:Lettuce_(220083045).jpeg |
| 03-iceglass.jpg | ice splash (no glass in frame — honest note) | CC0 | commons.wikimedia.org/wiki/File:On_Ice_(31516434600).jpg |
| 04-bottle.jpg | bottle condensation (macro) | CC0 | flickr.com photo 26260891120 |
| 05-hair.jpg | portrait / hair strands | CC0 | stocksnap.io/photo/BTFENA5E5V |
| 06-jar.jpg | glass jar (honey) | CC BY 2.0 → attribution | commons.wikimedia.org/wiki/File:Honey_(Italian-miele)_in_a_jar.jpg |

Stored under `work/ph1-testset/inputs/` (work/ = scratch, never published).

### Proof-only hero cutouts (ads2 pilot — ⚠️ NEVER in client work)

| File | Source | Status |
|---|---|---|
| `assets/cutouts/ads2-pilot/hero-burger.png` | WhatsApp sample pack #148 (provenance unknown) | **PROOF-ONLY** — do not ship |
| `assets/cutouts/ads2-pilot/hero-hotdog.png` | WhatsApp sample pack #151 (provenance unknown) | **PROOF-ONLY** — do not ship |
| `assets/cutouts/ads2-pilot/hero-juice.png` | WhatsApp sample pack #152, re-cut (u2net) | **PROOF-ONLY** — do not ship |
| `assets/cutouts/ads2-pilot/hero-chicken.png` | WhatsApp sample pack #147 (provenance unknown) | **PROOF-ONLY** — do not ship |
| `assets/cutouts/ads2-pilot/hero-fries.png` | CC0 (BK-French-Fries, Wikimedia Commons) | proof/internal — replace with licensed stock for client work |

**Rule:** every hero in `output/premium-proofs-*` is proof-only. Client deliverables must use licensed stock (Ph4 Pexels/Unsplash, logged here) or AI-generated heroes with cleared rights. **CC-BY attribution requirement:** the test table above includes CC BY 3.0 (`lettuce`) and CC BY 2.0 (`honey jar`) — if any CC-BY image is ever shown outside the studio, credit "via Wikimedia Commons" with the source link from that table.

### Models / ML weights (Ph1 — cutout + upscale)

| Model | File | License | Source | Note |
|---|---|---|---|---|
| U²-Net (u2net) | u2net.onnx | Apache-2.0 | github.com/xuebinqin/U-2-Net via rembg releases | legacy general |
| ISNet general-use | isnet-general-use.onnx | Apache-2.0 | github.com/xuebinqin/DIS via rembg releases | **studio default** |
| BiRefNet general | BiRefNet-general-epoch_244.onnx | MIT | github.com/ZhengPeng7/BiRefNet via rembg releases | **removed 2026-12-08** (973 MB, not viable on an 8 GB machine; re-download from the rembg release only if a future machine needs it) |
| BiRefNet general-lite | BiRefNet-general-bb_swin_v1_tiny-epoch_232.onnx | MIT | same | hard-case fallback |
| Real-ESRGAN ncnn-vulkan + x4plus models | vendor/realesrgan/* | BSD-3-Clause | github.com/xinntao/Real-ESRGAN v0.2.5.0 (macOS zip) | vendored under design/vendor/realesrgan |

Model files live in a shared `models/rembg` directory. All licences permit commercial use.

## Owner-supplied new batch (2026-12-11) — PROOF-ONLY

All images in `output/incoming/` (`photo-01`…`photo-25`, `hero-burger__v1.png`, `hero-fries__v1.png` — see `output/incoming/SOURCES.md`) are **owner-supplied with unconfirmed provenance → PROOF-ONLY, never client work**, until the owner confirms the source.
- `photo-01`…`photo-12` = **PaperBook-Lanka branding assets** (logos/banners) — project use only, never part of ad creatives.
- `photo-18`…`photo-24` = images containing **real brand packaging** (bottle mascot, sunflower oil, DairyVita milk, ViVA juice, water bottle + hand) → **cutout-quality tests ONLY** (per owner/Claude rule) — NOT to be used in ads.
- **designarena batch (2026-12-11)** — `hero-burger__v2 / hero-hotdog__v1 / hero-juice__v1 / hero-chicken__v1 / hero-fries__v2` (+ u2net/isnet/cmp cutouts + graded variants) — owner-stated AI-generated (DesignArena folder) → **PROOF-ONLY, never client work** until source confirmed.
- **designarena extras (2026-12-11)** — `extra-mealbox__v1 / extra-eggtoast__v1 / extra-breakfast__v1` — owner-stated generated → **PROOF-ONLY**.
