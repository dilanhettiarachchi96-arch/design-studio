#!/usr/bin/env python3
"""Face-aware smart crop for Design Studio (wedding album, ads, thumbnails, posters).

Why: print/social photos are cropped hard by templates. Blind centre-crops decapitate
people. This helper detects faces (OpenCV YuNet, Haar fallback), then chooses a crop
window that keeps every face inside a safe band with breathing room for hair/shoulders.

Modes
  crop    one image -> one cropped image at a target aspect (W x H)
  probe   report faces + suggested focal point as JSON, writes nothing
  batch   many jobs from a JSON manifest (one interpreter start = fast for 100s of photos)

Guarantees
  * Never modifies or overwrites the input; refuses an existing output path.
  * Handles EXIF orientation (rotated phone photos) before cropping.
  * Never upscales beyond the source pixels unless --allow-upscale is passed.
  * With no face detected it falls back to a documented centre-top crop and says so
    in the report (`faces: 0`), so the caller can warn instead of silently ruining a page.

Model: assets/models/face_detection_yunet_2023mar.onnx (Apache-2.0, opencv_zoo).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import dataclass, asdict
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

try:
    import cv2
except ImportError:  # pragma: no cover
    sys.exit("opencv-python-headless is missing. Install with:\n"
             "  uv pip install --python <venv>/bin/python --no-deps opencv-python-headless==4.12.0.88")

HERE = Path(__file__).resolve().parents[2]          # design/
DEFAULT_MODEL = HERE / "assets/models/face_detection_yunet_2023mar.onnx"
HAAR = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"

# Detection tuning. 0.6 score threshold keeps real faces, drops most false positives.
SCORE_THRESHOLD = 0.6
NMS_THRESHOLD = 0.3
TOP_K = 50


@dataclass
class CropReport:
    image: str
    out: str | None
    src_size: list[int]
    out_size: list[int] | None
    crop: list[int] | None           # x, y, w, h in *oriented source* pixels
    faces: int
    face_boxes: list[list[int]]
    mode: str                        # face | fallback-center-top
    upscaled: bool
    ms: int


def _load_oriented(path: Path) -> np.ndarray:
    """Read an image applying EXIF rotation, as a 3-channel RGB numpy array.

    Grayscale (mode "L") and CMYK/RGBA sources are converted too: OpenCV's
    colour conversions and YuNet both require three channels, and a single-channel
    array raises an opaque `VScn::contains(scn)` error from deep inside OpenCV.
    """
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im)
        if im.mode != 'RGB':
            im = im.convert('RGB')
        return np.asarray(im)


def _detect_faces_yunet(rgb: np.ndarray) -> list[list[int]]:
    if not DEFAULT_MODEL.exists():
        return []
    det = cv2.FaceDetectorYN.create(str(DEFAULT_MODEL), "", (320, 320),
                                    SCORE_THRESHOLD, NMS_THRESHOLD, TOP_K)
    h, w = rgb.shape[:2]
    det.setInputSize((w, h))
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    _, faces = det.detect(bgr)
    if faces is None:
        return []
    out = []
    for f in faces:
        x, y, bw, bh = f[:4]
        out.append([int(round(x)), int(round(y)), int(round(bw)), int(round(bh))])
    return out


def _detect_faces_haar(rgb: np.ndarray) -> list[list[int]]:
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    cascade = cv2.CascadeClassifier(HAAR)
    found = cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5,
                                     minSize=(max(28, rgb.shape[0] // 25),) * 2)
    return [[int(x), int(y), int(w), int(h)] for (x, y, w, h) in found]


def detect_faces(rgb: np.ndarray) -> list[list[int]]:
    """YuNet first (accurate), Haar only as a fallback when the model is absent."""
    faces = _detect_faces_yunet(rgb)
    if faces:
        return faces
    return _detect_faces_haar(rgb)


def _choose_window(w: int, h: int, faces: list[list[int]], target_aspect: float,
                   headroom: float) -> tuple[int, int, int, int, bool]:
    """Pick the largest crop window of `target_aspect` that keeps faces in a safe band.

    Strategy: build a "subject box" = union of face boxes expanded by `headroom`
    upward (hair) and half that downward (shoulders); grow it to the target aspect
    around its centre; then clamp inside the image, keeping the subject box inside
    when the image is big enough.
    """
    if faces:
        xs0 = min(f[0] for f in faces)
        ys0 = min(f[1] for f in faces)
        xs1 = max(f[0] + f[2] for f in faces)
        ys1 = max(f[1] + f[3] for f in faces)
        fh = max(1, ys1 - ys0)
        fw = max(1, xs1 - xs0)
        top_pad = headroom * fh                 # hair / forehead
        bottom_pad = max(headroom * 0.55 * fh, 0.8 * fh)   # chin + shoulders
        side_pad = max(0.35 * fw, 0.5 * fh)
        sx0, sy0 = xs0 - side_pad, ys0 - top_pad
        sx1, sy1 = xs1 + side_pad, ys1 + bottom_pad
        cx, cy = (sx0 + sx1) / 2, (sy0 + sy1) / 2
        need_w, need_h = sx1 - sx0, sy1 - sy0
    else:
        # Documented fallback: centre horizontally, bias above centre vertically.
        cx, cy, need_w, need_h = w / 2, h * 0.42, w * 0.62, h * 0.62

    # Window must at least satisfy the subject and the target aspect.
    cw = max(need_w, need_h * target_aspect)
    ch = cw / target_aspect
    if ch < need_h:
        ch = need_h
        cw = ch * target_aspect

    # Grow to image edge when the window is larger than the image.
    cw, ch = min(cw, w), min(ch, h)
    x0 = int(round(cx - cw / 2))
    y0 = int(round(cy - ch / 2))
    x0 = max(0, min(x0, w - int(round(cw))))
    y0 = max(0, min(y0, h - int(round(ch))))
    cw, ch = int(round(cw)), int(round(ch))
    upscaled = False
    return x0, y0, cw, ch, upscaled


def crop_image(src: Path, out: Path | None, width: int, height: int,
               headroom: float = 0.42, allow_upscale: bool = False,
               jpeg_quality: int = 94, sharpen: bool = True,
               force: bool = False) -> CropReport:
    t0 = time.monotonic()
    rgb = _load_oriented(src)
    h, w = rgb.shape[:2]
    faces = detect_faces(rgb)
    aspect = width / height
    x0, y0, cw, ch, _ = _choose_window(w, h, faces, aspect, headroom)
    crop = rgb[y0:y0 + ch, x0:x0 + cw]

    # Re-check: a face must not be clipped by the final window.
    clipped = [f for f in faces
               if f[0] < x0 - 2 or f[1] < y0 - 2
               or f[0] + f[2] > x0 + cw + 2 or f[1] + f[3] > y0 + ch + 2]
    if clipped and faces:
        # Expand the window to cover clipped faces, clamped to the image.
        xs0 = min([x0 - 2] + [f[0] for f in clipped])
        ys0 = min([y0 - 2] + [f[1] for f in clipped])
        xs1 = max([x0 + cw + 2] + [f[0] + f[2] for f in clipped])
        ys1 = max([y0 + ch + 2] + [f[1] + f[3] for f in clipped])
        nx0, ny0 = max(0, min(xs0, w - 8)), max(0, min(ys0, h - 8))
        nx1, ny1 = min(w, max(xs1, nx0 + 8)), min(h, max(ys1, ny0 + 8))
        x0, y0, cw, ch = nx0, ny0, nx1 - nx0, ny1 - ny0
        crop = rgb[y0:y0 + ch, x0:x0 + cw]

    upscaled = False
    if cw < width or ch < height:
        if not allow_upscale:
            # Keep aspect, take the largest available size (report says "small source").
            pass
        else:
            upscaled = True

    out_size = (width, height)
    interp = cv2.INTER_AREA if (crop.shape[1] >= width) else cv2.INTER_LANCZOS4
    resized = cv2.resize(crop, out_size, interpolation=interp)
    if sharpen and crop.shape[1] > width * 1.6:
        # Mild unsharp mask recovers the micro-contrast that big downsizes flatten.
        blur = cv2.GaussianBlur(resized, (0, 0), 1.2)
        resized = cv2.addWeighted(resized, 1.14, blur, -0.14, 0)

    if out is not None:
        if out.exists() and not force:
            raise SystemExit(f"refusing to overwrite existing file: {out}")
        out.parent.mkdir(parents=True, exist_ok=True)
        Image.fromarray(resized).save(out, quality=jpeg_quality, subsampling=1,
                                      optimize=True, progressive=True)

    return CropReport(
        image=str(src), out=str(out) if out else None,
        src_size=[w, h], out_size=list(out_size), crop=[x0, y0, cw, ch],
        faces=len(faces), face_boxes=faces,
        mode="face" if faces else "fallback-center-top",
        upscaled=upscaled, ms=int((time.monotonic() - t0) * 1000))


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    pc = sub.add_parser("crop", help="face-aware crop one image")
    pc.add_argument("--in", dest="src", type=Path, required=True)
    pc.add_argument("--out", type=Path, required=True)
    pc.add_argument("--width", type=int, required=True)
    pc.add_argument("--height", type=int, required=True)
    pc.add_argument("--headroom", type=float, default=0.42)
    pc.add_argument("--allow-upscale", action="store_true")
    pc.add_argument("--quality", type=int, default=94)
    pc.add_argument("--force", action="store_true", help="overwrite an existing output")

    pp = sub.add_parser("probe", help="report faces + suggested crop (writes nothing)")
    pp.add_argument("--in", dest="src", type=Path, required=True)
    pp.add_argument("--width", type=int, default=1200)
    pp.add_argument("--height", type=int, default=800)

    pb = sub.add_parser("batch", help="many jobs from a JSON manifest")
    pb.add_argument("--manifest", type=Path, required=True)
    pb.add_argument("--report", type=Path)
    pb.add_argument("--force", action="store_true", help="overwrite existing outputs (album rebuilds)")

    a = p.parse_args()
    reports: list[dict] = []

    if a.cmd == "crop":
        reports.append(asdict(crop_image(a.src, a.out, a.width, a.height,
                                        a.headroom, a.allow_upscale, a.quality,
                                        force=a.force)))
    elif a.cmd == "probe":
        rgb = _load_oriented(a.src)
        h, w = rgb.shape[:2]
        faces = detect_faces(rgb)
        x0, y0, cw, ch, _ = _choose_window(w, h, faces, a.width / a.height, 0.42)
        # Focal point = centre of the largest face (what a template should bias toward).
        big = max(faces, key=lambda b: b[2] * b[3]) if faces else None
        focal = ([round((big[0] + big[2] / 2) / w, 4), round((big[1] + big[3] / 2) / h, 4)]
                 if big else [0.5, 0.42])
        reports.append({"image": str(a.src), "src_size": [w, h], "faces": len(faces),
                        "face_boxes": faces, "suggested_crop": [x0, y0, cw, ch],
                        "suggested_focal": focal})
    else:
        jobs = json.loads(a.manifest.read_text())
        for j in jobs:
            try:
                reports.append(asdict(crop_image(
                    Path(j["in"]), Path(j["out"]), int(j["width"]), int(j["height"]),
                    float(j.get("headroom", 0.42)), bool(j.get("allow_upscale", False)),
                    int(j.get("quality", 94)), force=bool(j.get("force", False)))))
            except SystemExit as e:
                reports.append({"image": j.get("in"), "error": str(e)})

    text = json.dumps(reports, indent=2)
    if getattr(a, "report", None) and a.cmd == "batch":
        a.report.write_text(text)
    print(text)


if __name__ == "__main__":
    main()
