#!/usr/bin/env python3
"""Side-by-side comparison sheet for two cutouts on a test background.

The both-model rule: cut the same photo with two models, composite each on the
target background and pick the better one by eye. This writes that sheet.

  --a a.png --b b.png --out cmp.png [--labels u2net,isnet] [--bg '#8a8a8a']

Both images are scaled to the same height, separated by a gap, each labelled.
Prints a JSON report.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

HEIGHT = 900
GAP = 24
PAD = 24
LABEL_H = 40


def hex_color(value: str) -> tuple[int, int, int]:
    v = value.strip().lstrip("#")
    if len(v) != 6:
        raise SystemExit(f"bad --bg colour: {value!r} (use #rrggbb)")
    return tuple(int(v[i:i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--a", type=Path, required=True)
    ap.add_argument("--b", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--labels", default="A,B", help="comma-separated labels under each image")
    ap.add_argument("--bg", default="#8a8a8a", help="test background (#rrggbb)")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()

    from PIL import Image, ImageDraw, ImageFont

    for p in (a.a, a.b):
        if not p.is_file():
            raise SystemExit(f"input not found: {p}")
    if a.out.exists() and not a.force:
        raise SystemExit(f"refusing to overwrite existing file: {a.out}")

    labels = [s.strip() for s in a.labels.split(",")]
    while len(labels) < 2:
        labels.append("")

    bg = hex_color(a.bg)
    tiles = []
    for p in (a.a, a.b):
        with Image.open(p) as im:
            im = im.convert("RGBA")
            scale = HEIGHT / im.height
            tiles.append(im.resize((max(1, round(im.width * scale)), HEIGHT), Image.LANCZOS))

    w = PAD * 2 + tiles[0].width + tiles[1].width + GAP
    h = PAD * 2 + HEIGHT + LABEL_H
    sheet = Image.new("RGB", (w, h), bg)
    x = PAD
    for tile in tiles:
        sheet.paste(tile, (x, PAD), tile)
        x += tile.width + GAP

    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 24)
    except Exception:
        font = ImageFont.load_default()
    x = PAD
    for tile, label in zip(tiles, labels):
        draw.text((x + tile.width // 2, PAD + HEIGHT + 8), label, fill=(20, 20, 20),
                  font=font, anchor="ma")
        x += tile.width + GAP

    a.out.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(a.out, "PNG", optimize=True)
    print(json.dumps({
        "out": str(a.out), "size": [w, h], "bg": a.bg, "labels": labels,
        "sources": [str(a.a), str(a.b)],
    }))


if __name__ == "__main__":
    main()
