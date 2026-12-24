#!/usr/bin/env python3
"""QR code generator for Design Studio (segno — pure Python, no dependencies).

Used by the renderer when a design's data contains a QR spec, and by
`studio qr` for one-off codes. Kept in Python because segno is a tiny, audited
pure-Python package and this machine already has a venv for the helpers.

  --text "https://wa.me/94761935808"   payload (URL, phone, vCard, wifi…)
  --out poster-qr.png                 PNG path (parent folders are created)
  --size 512                          pixel size of the output image
  --dark #111111 --light #FFFFFF      colours (light may be "none" for transparent)
  --ecc M                             error correction L/M/Q/H (H = most robust)
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--size", type=int, default=512)
    ap.add_argument("--dark", default="#111111")
    ap.add_argument("--light", default="#FFFFFF")
    ap.add_argument("--ecc", default="M", choices=["L", "M", "Q", "H"])
    ap.add_argument("--border", type=int, default=2, help="quiet-zone modules (min 2, 4 is safest)")
    a = ap.parse_args()

    try:
        import segno
    except ImportError:
        sys.exit("segno is missing. Install with:\n"
                 "  uv pip install --python <venv>/bin/python segno")

    out: Path = a.out
    if out.exists():
        sys.exit(f"refusing to overwrite existing file: {out}")
    out.parent.mkdir(parents=True, exist_ok=True)

    light = None if a.light.lower() in ("none", "transparent") else a.light
    qr = segno.make(a.text, error=a.ecc)
    qr.save(str(out), scale=max(1, a.size // (qr.symbol_size(scale=1)[0])),
            border=max(2, a.border), dark=a.dark, light=light)

    print(json.dumps({
        "out": str(out),
        "bytes": out.stat().st_size,
        "modules": int(qr.symbol_size(scale=1)[0]),
        "version": int(qr.version),
        "ecc": a.ecc,
        "text": a.text,
    }, indent=2))


if __name__ == "__main__":
    main()
