#!/usr/bin/env python3
"""Plain LANCZOS resize — the safe upscale for alpha mattes.

realesrgan-ncnn-vulkan leaves tile artifacts on alpha mattes (learned on the
chicken hero, see PREMIUM-ADS-LOG.md), so cutouts are scaled with PIL LANCZOS
instead: smooth edges, no tiles. Optional 1 px feather after the resize.

  --in in.png --out big.png --scale 2 [--feather 0] [--force]

Refuses an existing output unless --force. Prints a JSON report.
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--in", dest="src", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--scale", type=float, default=2)
    ap.add_argument("--feather", type=float, default=0,
                    help="gaussian blur of the alpha channel after resize (px; ~0.5-0.8)")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()

    from PIL import Image, ImageFilter

    if not a.src.is_file():
        raise SystemExit(f"input not found: {a.src}")
    if a.out.exists() and not a.force:
        raise SystemExit(f"refusing to overwrite existing file: {a.out}")

    t0 = time.monotonic()
    with Image.open(a.src) as im:
        im = im.convert("RGBA")
        in_size = im.size
        out_size = (round(im.width * a.scale), round(im.height * a.scale))
        big = im.resize(out_size, Image.LANCZOS)
    if a.feather > 0:
        alpha = big.getchannel("A").filter(ImageFilter.GaussianBlur(a.feather))
        big.putalpha(alpha)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    big.save(a.out, "PNG", optimize=True)
    print(json.dumps({
        "in": str(a.src), "out": str(a.out),
        "in_size": list(in_size), "out_size": list(out_size),
        "scale": a.scale, "feather": a.feather, "method": "lanczos",
        "ms": int((time.monotonic() - t0) * 1000),
    }))


if __name__ == "__main__":
    main()
