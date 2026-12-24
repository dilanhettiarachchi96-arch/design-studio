#!/usr/bin/env python3
"""Photo / cutout colour grading for Design Studio — CPU, PIL + numpy.

Presets: warm · cool · cinematic · vibrant · fade · mono · premium
--intensity 0..1.5 scales every effect (default 1.0; use 0.6–0.8 for subtle
social-media grades).

Works on RGBA or RGB. Alpha is preserved untouched. Output: PNG, or JPG
(composited on white) when the output path ends in .jpg/.jpeg.
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

PRESETS = {
    #            temp(R+/B-)  sat   contrast  bright  lift   gamma  vignette
    "warm":      {"temp": +0.12, "sat": 1.06, "contrast": 1.02, "bright": 1.01},
    "cool":      {"temp": -0.12, "sat": 1.04, "contrast": 1.02, "bright": 1.00},
    "cinematic": {"temp": +0.04, "sat": 0.92, "contrast": 1.10, "bright": 0.99,
                  "lift": 0.02, "gamma": 0.98},
    "vibrant":   {"temp": +0.02, "sat": 1.28, "contrast": 1.08, "bright": 1.01},
    "fade":      {"temp":  0.00, "sat": 0.84, "contrast": 0.90, "bright": 1.02,
                  "lift": 0.06},
    "mono":      {"sat": 0.00, "contrast": 1.08, "bright": 1.00},
    "premium":   {"temp": +0.05, "sat": 1.08, "contrast": 1.06, "bright": 1.01,
                  "vignette": 0.10},
}


def grade(src: Path, out: Path, preset: str, intensity: float = 1.0) -> dict:
    if preset not in PRESETS:
        raise SystemExit(f"unknown preset '{preset}' (allowed: {', '.join(PRESETS)})")
    if not 0 < intensity <= 1.5:
        raise SystemExit("--intensity must be within (0, 1.5]")

    from PIL import Image, ImageOps
    import numpy as np

    t0 = time.monotonic()
    p = PRESETS[preset]
    temp = p.get("temp", 0.0) * intensity
    sat = 1 + (p.get("sat", 1.0) - 1) * intensity
    con = 1 + (p.get("contrast", 1.0) - 1) * intensity
    bri = 1 + (p.get("bright", 1.0) - 1) * intensity
    lift = p.get("lift", 0.0) * intensity
    gam = 1 + (p.get("gamma", 1.0) - 1) * intensity
    vig = p.get("vignette", 0.0) * intensity

    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert("RGBA")
        arr = np.asarray(im, dtype=np.float32) / 255.0
    rgb, a = arr[..., :3], arr[..., 3:]

    # temperature: warm raises R / lowers B (and the reverse when negative)
    rgb = np.stack([rgb[..., 0] * (1 + temp), rgb[..., 1], rgb[..., 2] * (1 - temp)], axis=-1)
    # saturation around luma
    luma = (rgb * np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)).sum(-1, keepdims=True)
    rgb = luma + (rgb - luma) * sat
    # brightness -> lift (black point) -> contrast -> gamma
    rgb = rgb * bri
    rgb = lift + rgb * (1 - lift)
    rgb = (rgb - 0.5) * con + 0.5
    rgb = np.clip(rgb, 0, 1) ** gam

    if vig > 0:
        h, w = rgb.shape[:2]
        yy, xx = np.mgrid[0:h, 0:w]
        d = np.sqrt(((xx - w / 2) / (w / 2)) ** 2 + ((yy - h / 2) / (h / 2)) ** 2)
        mask = np.clip(1 - vig * np.clip(d - 0.55, 0, None) ** 1.6, 0, 1)[..., None]
        rgb = rgb * mask

    out_arr = np.concatenate([np.clip(rgb, 0, 1) * 255, a * 255], axis=-1).astype("uint8")
    result = Image.fromarray(out_arr, "RGBA")

    if out.exists():
        raise SystemExit(f"refusing to overwrite existing file: {out}")
    out.parent.mkdir(parents=True, exist_ok=True)
    if out.suffix.lower() in (".jpg", ".jpeg"):
        flat = Image.new("RGB", result.size, (255, 255, 255))
        flat.paste(result, mask=result.getchannel("A"))
        flat.save(out, "JPEG", quality=92, optimize=True)
    else:
        result.save(out, "PNG", optimize=True)

    return {"in": str(src), "out": str(out), "preset": preset,
            "intensity": intensity, "size": list(result.size),
            "ms": int((time.monotonic() - t0) * 1000)}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--in", dest="src", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--preset", required=True, choices=sorted(PRESETS))
    ap.add_argument("--intensity", type=float, default=1.0)
    a = ap.parse_args()
    print(json.dumps(grade(a.src, a.out, a.preset, a.intensity), indent=2))


if __name__ == "__main__":
    main()
