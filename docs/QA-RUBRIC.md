# QA-RUBRIC.md — visual rubric + pilot scorecard

From the master plan (Phase 7): every proof is **viewed** and scored 1–10 on the
eight criteria below. **Pass = average ≥ 8 and no single criterion < 7.**
If a proof fails, fix and re-render (max 3 rounds), then report the remaining
weakness honestly. Scores are recorded per round so progress is visible.

## Criteria

1. **Hero impact** — does one image own the frame at thumbnail size?
2. **Type hierarchy** — does the eye travel headline → price → CTA without fight?
3. **Depth / lighting realism** — shadows, lifts, does the hero sit IN the scene?
4. **Colour harmony** — ≤ 3 hues in play, brand palette respected, contrast held.
5. **Alignment / spacing** — consistent margins and safe zones (≥ 5 %), nothing cramped.
6. **Price / CTA clarity** — price and action readable in one glance, high contrast.
7. **Sinhala rendering quality** — shaping correct (no broken conjuncts), line-height sane, no tofu.
8. **Agency-level feel** — would this hold up next to the reference family in the sample pack?

## Pilot round 1 — T01 · T03 · T05 (2026-12-08, portrait 1080×1350, brand food-red)

| Criterion | T01 | T03 | T05 |
|---|---|---|---|
| 1 Hero impact | 9 | 9 | 8.5 |
| 2 Type hierarchy | 9 | 8.5 | 8.5 |
| 3 Depth / lighting | 8 | 8 | 8 |
| 4 Colour harmony | 9 | 9 | 9 |
| 5 Alignment / spacing | 9 | 8.5 | 8.5 |
| 6 Price / CTA clarity | 9 | 9 | 8.5 |
| 7 Sinhala rendering | 9 | 9 | 9 |
| 8 Agency-level feel | 8.5 | 8 | 8 |
| **Average** | **8.8 ✓** | **8.6 ✓** | **8.5 ✓** |

**All three pass** (avg ≥ 8, none < 7).

### Honest weaknesses (v1)

- **T01** — hot-dog cutout edge goes slightly soft at the bun base; headline
  line 2 sits mostly behind the hero (intended "text-behind" effect, but ~2
  glyphs of "හොට්" hide — legible, dramatic; fine).
- **T03** — faint off-white halos around the fries pile and under the burger
  (source photos had soft shadows on white; `defringe` couldn't fully clear
  them). Fix candidates: white-kill alpha pass (tested — helps some photos,
  risks speckle), a BiRefNet-lite re-cut at night, or a grade/desat pass.
- **T05** — vertical word and hero overlap is subtle at portrait (straw nearly
  touches the final "E"); the floaters are decorative SVG slices, not real
  fruit cutouts (fine for v1, richer floaters in Ph3+ later).

### Pilot round 2 — T02 · T06 · T07 + T03 halo re-test (2026-12-09, food-red, portrait)

**Halo fix (Claude item 1):** defringe **v2b** shipped (edge band α<0.995, strength 0.85, radius 3 + halo-trim: near-white/neutral-grey with α<0.85 faded ×0.32; fully-opaque pixels untouched). Fair A/B on identical raw mattes → `fair-compare.png`: burger under-bun white line clearly reduced; fries gaps cleaner. **Side-effect found & handled:** the halo-trim washes light-coloured subjects (cream buns) — per the new both-model rule, burger & hotdog moved to **u2net** which keeps those buns intact.

**Cutout model winners per image (both models run, side-by-side on the target red bg, better kept):**
| Image | Winner | Why |
|---|---|---|
| fries | **isnet + v2b** | cleaner; u2net kept a faint dark shadow smudge under the pile |
| burger | **u2net** | isnet+v2b washed the bottom bun pale + left a plate sliver |
| hotdog | **u2net** | same bun-wash issue on the isnet version |
| juice glass | **u2net** | isnet left white backdrop patches around the fruit |
| chicken | **u2net** | isnet left a plate-ghost ring; u2net even keeps the sauce cup |

**Scoring: DEFERRED to owner review** (per instruction — no self-scoring). Exact deliverable set for review: `output/premium-proofs-2026-12-09/` (T02 · T03 · T06 · T07, PNG @2160×2700 + JPG q92 each).

## Review round 2 → rework v2 (owner + Claude, 2026-12-09 10:1x–10:5x)

**All review items applied; finals regenerated. Scoring still deferred to owner.**

- **Edge decontamination v3 shipped** (`removebg.py`): new `isolate` op (largest connected component — kills disconnected ghost blobs) + new `defringe` (pixels within 3 px of the alpha edge take RGB from the nearest pixel ≥ 4 px inside; **no alpha fading** — light buns survive) + 1 px feather. Evidence: `docs/edge-evidences-2026-12-09.png` (3× crops: burger ghost before/after + chicken lettuce before/after, red row; cutouts on dark row).
- **Cutout model winners (both models re-run with v3, side-by-side kept):** fries = **isnet** (golden, clean) · burger/hotdog/juice/chicken = **u2net**. Note: realesrgan has **tile artifacts on alpha mattes** — the chicken hero was rebuilt with a plain **LANCZOS ×2** upscale (smooth, no tiles) per the review's "no nearest-neighbour scaling" rule.
- **Template fixes:** T02 — offer is now a solid badge fully on the cream field (arrow inside, no digit overlap), headline width 0.60 to clear it, hero enlarged + moved down to fill the bottom, glow + 3 floaters; chicken re-cut smooth. T03 — subline capped at 58 % (2 lines, clear of badge), fries smaller/tucked behind the burger (golden, not full-width), ORDER pill below the burger, glow + contact shadow + 4 floaters. T06 — hero shrunk/lowered so it covers ≤ ~35 % of "DOG" (both words readable), footer restyled to pure white on 0.72 dark (≥ 4.5:1), glow + shadow + 3 floaters. T07 — fries + juice added to match the copy, both behind the burger; glow + shadow + 3 floaters.
- **Photo-derived floaters were abandoned**: in the source cutouts the fruit/plate is one connected opaque component with its backdrop, so crops carry rectangular slabs; floaters are clean stylized SVG slices/sparkles instead (documented).
- **DEMO DATA marked** in all four pilot JSONs (`$comment`) + examples; **Sinhala proofreading table**: `docs/SINHALA-PROOFREADING.md` (19 strings across the 4 ads).
- **Deliverable set:** `output/premium-proofs-2026-12-09/` → `T02-final / T03-final / T06-final / T07-final` (PNG @2160×2700 + JPG q92) + **`CONTACT-SHEET-v2.png`** (2400×794).

## Bugs found & fixed during the pilot (worth remembering)

1. **tokens.css `#canvas { background: var(--paper) }` is ID-strength** — any
   template that sets a background on the canvas CLASS loses to it. Put
   full-bleed fields on a child div (T01 pattern). (T03 shipped cream-bg once
   because of this.)
2. Headline accent token (`<em>…</em>`): escape everything first, then reopen
   the token — the "smart" regex leaked partial escapes.
3. Node 26 type-stripper chokes on `const { promises as fs } = await import(…)`
   in these TS files — use `(await import('node:fs')).promises`.

## Review round 3 → final fix round (v3.2, owner + Claude, 2026-12-09 11:5x–12:1x)

**All 6 items + addendum from the v2 review applied; finals regenerated. Scoring remains deferred to the owner (no self-scores).**

- **T06:** hero → left 58 % · top 53 % · height 0.28 → "HOT" and "DOG" both fully readable (hero covers ≤ ~35 %).
- **T03:** subline shortened (`t03-combo-si.json` → "බර්ගර් + ෆ්රයි + යූෂ — ලාභයි!") — clear of the price badge; fries **re-cut with isnet WITHOUT `isolate`** (straight rectangular cut edge gone) + warm grade (temp .10 / sat 1.18 / con 1.06 / bri 1.02) + bottom-band grey de-ghost → golden; burger **re-cut u2net + `isolate(30)` + manual corner alpha-erase** → lower-left green/grey fragment gone; ORDER pill stays below the burger.
- **T07:** starburst moved to top 40.5 % / right 3 % and juice glass to right 15 % / top 59.5 % / h 0.215 → **glass fully clear of the burst**; floater f2 no longer overlaps the WEEKEND headline; grey ghost under fries gone.
- **T02:** "රසමයි!" tail sits above the arc; badge arrow `rotate(-15deg)` points toward the chicken; steam floaters.
- **Floater policy:** sesame / steam / spark **only** — orange-slice floaters removed from the chicken/hotdog/burger ads ("quality over quantity").
- **Deliverables (latest):** `output/premium-proofs-2026-12-09/` → `T02-final / T03-final / T06-final / T07-final` (PNG @2160×2700 + JPG q92, from the 12:05:59–12:10:12 renders) + **`CONTACT-SHEET-v3.png`** (2592×861; v2 kept for comparison).
- **Remaining honest nits (no scores):** T02 — tail close to the panel edge; steam floaters very subtle. T03 — fries tips lightly touch the burger bun (reads as depth); juice-slice near the contact shadow. T06 — D/O of "DOG" partially behind the hero by design (within ≤ 35 %; readable). T07 — burst↔glass gap tight (clear); a few pale strands on the fries' left edge.
- **Stop-polishing point reached** (owner instruction). T04–T24 remain on hold; next: Ph4-prep (code only).
