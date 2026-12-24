#!/usr/bin/env python3
"""Real-ESRGAN (ncnn-vulkan) upscaler for Design Studio — alpha-aware.

  studio upscale --in photo.png --out big.png [--scale 2|3|4] [--model realesrgan-x4plus]

The ncnn tool works on RGB; when the input has transparency the alpha channel
is upscaled in its own pass (as a grey image) and re-attached, so cutouts keep
a sharp matte edge instead of growing a white halo.

Runs the x86_64 macOS binary (via Rosetta). If Vulkan init fails the run is
retried with -g -1 (CPU) so the command still gets the job done on machines
without a usable GPU path.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

MODELS = ("realesrgan-x4plus", "realesrgan-x4plus-anime")


def _run_tool(binary: str, src: Path, dst: Path, scale: int, model_dir: str,
              model: str, gpu: str | None) -> tuple[bool, str]:
    argv = [binary, "-i", str(src), "-o", str(dst), "-s", str(scale),
            "-m", model_dir, "-n", model]
    if gpu is not None:
        argv += ["-g", gpu]
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=900)
    except subprocess.TimeoutExpired:
        return False, "timeout after 900s"
    ok = proc.returncode == 0 and dst.exists()
    return ok, (proc.stderr or proc.stdout or "").strip()[-500:]


def upscale(src: Path, out: Path, binary: str, model_dir: str,
            scale: int = 2, model: str = "realesrgan-x4plus") -> dict:
    from PIL import Image, ImageOps

    if model not in MODELS:
        raise SystemExit(f"unknown model '{model}' (allowed: {', '.join(MODELS)})")
    if scale not in (2, 3, 4):
        raise SystemExit("--scale must be 2, 3 or 4")
    if not Path(binary).exists():
        raise SystemExit(f"the Real-ESRGAN binary is missing: {binary}")
    if not Path(model_dir).exists():
        raise SystemExit(f"the model dir is missing: {model_dir}")
    if out.exists():
        raise SystemExit(f"refusing to overwrite existing file: {out}")

    t0 = time.monotonic()
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im)
        has_alpha = im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)
        if has_alpha:
            rgba = im.convert("RGBA")
            planes = [rgba.convert("RGB"), rgba.getchannel("A").convert("L")]
        else:
            planes = [im.convert("RGB")]

    tmp = Path(tempfile.mkdtemp(prefix="studio-upscale-"))
    passes = []
    try:
        outputs: list[Path] = []
        for i, plane in enumerate(planes):
            plane_path = tmp / f"plane{i}.png"
            plane.save(plane_path, "PNG")
            big = tmp / f"plane{i}-big.png"
            ok, log = _run_tool(binary, plane_path, big, scale, model_dir, model, gpu=None)
            if not ok:
                # Vulkan/GPU path failed — retry once on CPU (-g -1).
                ok, log2 = _run_tool(binary, plane_path, big, scale, model_dir, model, gpu="-1")
                if not ok:
                    raise SystemExit(f"realesrgan failed: {log or log2}")
                passes.append({"plane": i, "gpu": "cpu", "log": log2})
            else:
                passes.append({"plane": i, "gpu": "auto", "log": log})
            outputs.append(big)

        if len(outputs) == 2:
            rgb_big = Image.open(outputs[0]).convert("RGB")
            alpha_big = Image.open(outputs[1]).convert("L")
            if alpha_big.size != rgb_big.size:
                alpha_big = alpha_big.resize(rgb_big.size, Image.BILINEAR)
            result = rgb_big.convert("RGBA")
            result.putalpha(alpha_big)
        else:
            result = Image.open(outputs[0]).convert("RGB")

        out.parent.mkdir(parents=True, exist_ok=True)
        result.save(out, "PNG", optimize=True)
        src_size = Image.open(src).size
        return {"in": str(src), "out": str(out), "scale": scale, "model": model,
                "alpha": has_alpha, "in_size": list(src_size),
                "out_size": list(result.size),
                "passes": passes, "ms": int((time.monotonic() - t0) * 1000)}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--in", dest="src", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--bin", dest="binary", required=True)
    ap.add_argument("--model-dir", required=True)
    ap.add_argument("--scale", type=int, default=2)
    ap.add_argument("--model", default="realesrgan-x4plus")
    a = ap.parse_args()
    print(json.dumps(upscale(a.src, a.out, a.binary, a.model_dir, a.scale, a.model), indent=2))


if __name__ == "__main__":
    main()
