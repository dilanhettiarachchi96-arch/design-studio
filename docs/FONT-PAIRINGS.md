# FONT-PAIRINGS.md — recommended combinations for premium ads

Companion to `assets/fonts/manifest.json` (24 families, all OFL-1.1 — see `LICENSES.md`).
Every pairing below is *heads + body*: pick a headline face for the hook, a body face for the sub-line / price / CTA. Weights shown as ranges for variable fonts.

## Sinhala (primary script for LK ads)

| # | Headline | Body | Feel | Fits |
|---|---|---|---|---|
| S1 | **Noto Serif Sinhala** 700–900 | **Noto Sans Sinhala** 400/500 | classic, editorial | premium services, education, notices |
| S2 | **Gemunu Libre** 600–800 | **Noto Sans Sinhala** 400 | modern, punchy | deals, launch posts, retail |
| S3 | **Yaldevi** 600–700 | **Noto Sans Sinhala** 400 | clean, techy | apps, delivery, finance |
| S4 | **Abhaya Libre** 700 (static) | **Noto Sans Sinhala** 400 | warm serif | food, weddings, greeting cards |

Rule: Sinhala headlines from display faces stay on **one line** if possible; if it wraps, drop a weight (800→700) before shrinking size.

## English / Latin (the sales language of most LK social ads)

| # | Headline | Body | Feel | Fits |
|---|---|---|---|---|
| E1 | **Playfair Display** 700–900 | **Inter** 400/500 | luxury, boutique | jewellery, hotels, salons |
| E2 | **Anton** 400 or **Bebas Neue** 400 | **Manrope** 500/600 | loud, high-CTA | flash sales, price-led ads |
| E3 | **Oswald** 600–700 | **Oswald** 300–400 | condensed tandem | posters, event lineups |
| E4 | **Fraunces** 700–900 | **Lora** 400 | warm premium | cafés, crafts, organic |
| E5 | **Space Grotesk** 600–700 | **Inter** 400 | techy clean | SaaS, gadgets, courses |
| E6 | **Sora** 600–700 | **Manrope** 400 | minimal tech | apps, fintech |
| E7 | **Poppins** 600 (static) / **Montserrat** 700 | **Poppins** 400 / **Montserrat** 400 | friendly geometric | general retail, kids, food |
| E8 | **Fredoka** 500–600 | **Manrope** 400 | playful | toys, kids classes, milk bars |
| E9 | **Archivo Black** 400 | **Lexend** 400 | brutalist | streetwear, gyms |
| E10 | **Montserrat** 800 | **Montserrat** 400 | single-family system | when in doubt — always works |

## Mixed Sinhala + English (very common in one ad)

| # | Sinhala line | English line | Glue |
|---|---|---|---|
| M1 | Yaldevi 600 | **Montserrat** 700 | similar geometric skeleton; keep both 600–700 |
| M2 | Gemunu Libre 700 | **Anton**/Bebas 400 | both condensed-ish; let Sinhala be 5–8 % larger (Gemunu sits tall) |
| M3 | Noto Sans Sinhala 700 | **Inter** 700 | best default; identical vertical rhythm |
| M4 | Noto Serif Sinhala 700 | **Playfair Display** 800 | serif↔serif premium |

## Tamil

| # | Headline | Body |
|---|---|---|
| T1 | **Noto Sans Tamil** 700 | **Noto Sans Tamil** 400 |
| T2 | **Montserrat** 700 (English hook) | **Noto Sans Tamil** 400 (Tamil sub-line) |

## Rules of thumb

1. **Two families max per ad** (headline + body); a third face only for a price sticker.
2. **Contrast, not cousins:** display serif ↔ neutral sans; two geometric sans side-by-side reads as a mistake.
3. Weight: headline ≥ 600; body 400–500; never regular-weight headlines on busy photos — stroke contrast disappears.
4. Sinhala faces render taller at the same px — size Sinhala text ~5–8 % smaller than Latin for optical equality (or line-height 1.15 instead of 1.2).
5. On WhatsApp-sized formats (1080 wide), anything under 36 px body text is unreadable after compression — check at 50 % zoom.
6. `Archivo Black`, `Anton`, `Bebas Neue` are single-weight (400): don't ask the engine for 700 — it will synthesise and look smeared. These three are banned as body faces entirely.
