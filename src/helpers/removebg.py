#!/usr/bin/env python3
"""Background removal (cutout) for Design Studio — CPU rembg.

Models (ONNX) live in U2NET_HOME; this script never downloads anything:
  u2net.onnx               legacy general model
  isnet-general-use.onnx   sharper edges, general photography (default)
  birefnet-general.onnx    best edges, heavy — benchmark before daily use

Refine ops (comma list, applied in the given order):
  trim      crop to the alpha bounding box + a small pad
  isolate   keep only the largest connected component (drops plate
            fragments / disconnected ghost blobs)
  defringe  edge colour decontamination v3: pixels within 3 px of the
            alpha edge take RGB from the nearest pixel >= 4 px inside
            the subject; colours are never faded
  feather   soften the matte edge with a small gaussian (~1 px)

Guarantees: input untouched, refuses an existing output, alpha PNG out.
"""
from __future__ import annotations

import argparse
import io
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(HERE / "src/helpers"))

DEFAULT_MODEL_DIR = "~/creator-ads-studio/models/rembg"  # override via config.json python.rembgModelDir
MODELS = ("u2net", "isnet-general-use", "birefnet-general", "birefnet-general-lite")
REFINE_OPS = ("trim", "isolate", "defringe", "feather")
REFINE_ALL = "trim,isolate,defringe,feather"


def _trim(im, pad: int = 8):
    """Crop to the alpha bounding box (plus pad) so the cutout is tight."""
    box = im.getchannel("A").getbbox()
    if not box:
        return im
    x0, y0, x1, y1 = box
    return im.crop((max(0, x0 - pad), max(0, y0 - pad),
                    min(im.width, x1 + pad), min(im.height, y1 + pad)))


def _isolate(im, thresh: int = 8):
    """Keep only the largest connected component of the alpha matte — removes
    disconnected backdrop leftovers, plate fragments and floating specks
    (owner review A: the grey ghost blob next to the burger)."""
    import numpy as np
    import cv2
    from PIL import Image

    arr = np.asarray(im, dtype=np.float32)
    a = arr[..., 3]
    mask = (a > thresh).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    if n <= 2:
        return im                                   # single component already
    areas = stats[1:, cv2.CC_STAT_AREA]
    keep = 1 + int(np.argmax(areas))
    arr[..., 3] = a * (lab == keep)
    return Image.fromarray(arr.astype("uint8"), "RGBA")


def _defringe(im, radius_px: int = 3, inside_px: int = 4):
    """Edge colour decontamination v3 (owner review item 4 — replaces the old
    alpha-trim): for every pixel within `radius_px` of the alpha edge, take the
    RGB of the nearest pixel at least `inside_px` inside the subject. Colours
    (light buns included) are NEVER faded — only the edge band is recoloured,
    then the matte gets a 1 px feather in the separate `feather` step."""
    import numpy as np
    import cv2
    from PIL import Image

    arr = np.asarray(im, dtype=np.float32)
    rgb, a = arr[..., :3], arr[..., 3]
    subject = (a > 3).astype(np.uint8)              # any meaningful alpha
    k_in = np.ones((2 * inside_px + 1, 2 * inside_px + 1), np.uint8)
    interior = cv2.erode(subject, k_in, iterations=1).astype(bool)
    if not interior.any():
        return im
    k_band = np.ones((2 * radius_px + 1, 2 * radius_px + 1), np.uint8)
    inner_band = cv2.erode(subject, k_band, iterations=1).astype(bool)
    band = subject.astype(bool) & ~inner_band       # within 3 px of the edge

    # nearest interior pixel per band pixel — cv2 EDT with pixel labels
    src = (~interior).astype(np.uint8)
    _, labels = cv2.distanceTransformWithLabels(src, cv2.DIST_L2, 3,
                                               labelType=cv2.DIST_LABEL_PIXEL)
    zero = ~interior
    coords = np.argwhere(zero)                      # (N,2) row-major y,x
    lab_at_zero = labels[zero].ravel()              # same row-major order
    lut = np.zeros(int(labels.max()) + 1, dtype=np.int64)
    lut[lab_at_zero] = np.arange(len(coords))

    lab_sel = labels[band]
    nearest = coords[lut[lab_sel]]                  # (M,2)
    rgb_new = rgb.copy()
    rgb_new[band] = rgb[nearest[:, 0], nearest[:, 1]]
    out = np.concatenate([rgb_new, a[..., None]], axis=-1)
    return Image.fromarray(out.astype("uint8"), "RGBA")


def _feather(im, radius: float = 0.6):
    from PIL import ImageFilter
    alpha = im.getchannel("A").filter(ImageFilter.GaussianBlur(radius))
    im.putalpha(alpha)
    return im


def cutout(src: Path, out: Path, model_dir: str = DEFAULT_MODEL_DIR,
           model: str = "u2net", refine: tuple = ("feather",)) -> dict:
    os.environ.setdefault("U2NET_HOME", model_dir)
    from rembg import remove, new_session          # imported late: ~1s cost
    from PIL import Image, ImageOps

    t0 = time.monotonic()
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert("RGBA")
        session = new_session(model)
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        cut = remove(buf.getvalue(), session=session, alpha_matting=False)
        result = Image.open(io.BytesIO(cut)).convert("RGBA")

    applied = []
    for op in refine:
        if op == "trim":
            result = _trim(result)
        elif op == "isolate":
            result = _isolate(result)
        elif op == "defringe":
            result = _defringe(result)
        elif op == "feather":
            result = _feather(result)
        applied.append(op)

    if out.exists():
        raise SystemExit(f"refusing to overwrite existing file: {out}")
    out.parent.mkdir(parents=True, exist_ok=True)
    result.save(out, "PNG", optimize=True)

    # Alpha coverage is a cheap sanity signal (0 = nothing found, 1 = everything).
    alpha = result.getchannel("A")
    hist = alpha.histogram()
    total = sum(hist) or 1
    opaque = sum(hist[200:]) / total
    return {"in": str(src), "out": str(out), "model": model, "refine": applied,
            "size": list(result.size), "subject_coverage": round(opaque, 4),
            "ms": int((time.monotonic() - t0) * 1000)}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--in", dest="src", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--model-dir", default=DEFAULT_MODEL_DIR)
    ap.add_argument("--model", default="u2net", choices=MODELS)
    ap.add_argument("--refine", default="feather",
                    help="comma list of: trim,defringe,feather (order matters; "
                         "empty string = raw rembg matte)")
    ap.add_argument("--no-feather", action="store_true",
                    help="legacy shortcut for --refine ''")
    a = ap.parse_args()
    if a.no_feather:
        refine: tuple = ()
    else:
        refine = tuple(p.strip() for p in a.refine.split(",") if p.strip())
        bad = [p for p in refine if p not in REFINE_OPS]
        if bad:
            raise SystemExit(f"unknown refine op(s): {', '.join(bad)} "
                             f"(allowed: {', '.join(REFINE_OPS)})")
    import json
    print(json.dumps(cutout(a.src, a.out, a.model_dir, a.model, refine), indent=2))


if __name__ == "__main__":
    main()
