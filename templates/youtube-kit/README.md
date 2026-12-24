# youtube-kit

Motion specs for channel furniture, kept in the same studio as the stills.

**What is here:** `compositions.json` — six composition specs (intro, outro,
lower-third, subscribe, end-screen, chapter card) with sizes, durations,
element positions, brand-token references and animation timings. `template.json`
exposes the kit to `studio list`.

**What is deliberately not here:** React/Remotion component code. Remotion
4.0.545 is already vendored in this project at
`vendor/remotion` (see `config.json → video.remotionRoot`),
and the specs are written so a composition can be implemented against them
without touching brand values — every colour, font and logo reference points at
the same `brands/<id>/brand.json` the posters use.

## Using a spec

```bash
# 1. which compositions exist, and what sizes
cat templates/youtube-kit/compositions.json | python3 -m json.tool | head -40

# 2. still frame of any composition (for a thumbnail or a review still)
studio render thumbnail --brand coderlanka --example --variant 4

# 3. lower-third names come from your data, so keep them in one file per video
```

## Contract for an implementation

| Spec field | Means |
| --- | --- |
| `brand` | Brand kit id; resolve colours/fonts/logo from `brands/<id>/brand.json` |
| `size` | Composition dimensions in px at 1× |
| `durationSeconds` | Length at `frameRate` (30 unless the channel differs) |
| `elements[].font` | A key into `brand.fonts` (`heading`, `body`) — never a literal family |
| `elements[].from` / `to` | Seconds; animations happen at the start of the range |
| `languageAware: true` | Text may be Sinhala/Tamil; use the script faces and `\n`-safe line breaks (`line-height: 1.6`) |
| `slot.rect` | `[x, y, width, height]` inside the safe area, for YouTube's own end-screen elements |

Safe areas assumed: 10% margin on all sides for text, 12% from the bottom for
anything a player control bar can cover.
