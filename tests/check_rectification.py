"""Compare camera.js to OpenCV on the same decoded RGB pixels, entirely in RAM."""

import argparse
import json
from pathlib import Path
import subprocess

import cv2
import numpy as np


NODE = """
import { readFileSync } from 'node:fs';
import { rectify } from './camera.js';
const input = readFileSync(0);
const end = input.indexOf(10);
const profile = JSON.parse(input.subarray(0, end));
const data = new Uint8ClampedArray(input.subarray(end + 1));
const frame = rectify({width: profile.width, height: profile.height, data}, profile);
process.stdout.write(Buffer.concat([Buffer.from(frame.data), Buffer.from(frame.valid)]));
"""


def check(profile, path):
    image = cv2.imread(str(path), cv2.IMREAD_COLOR)
    w, h = profile["width"], profile["height"]
    if image is None or image.shape[:2] != (h, w):
        raise ValueError("照片不可读或与标定分辨率不符。")
    rgba = cv2.cvtColor(image, cv2.COLOR_BGR2RGBA)
    header = json.dumps(profile, allow_nan=False).encode("utf8") + b"\n"
    result = subprocess.run(["node", "--input-type=module", "-e", NODE],
                            cwd=Path(__file__).resolve().parents[1],
                            input=header + rgba.tobytes(), stdout=subprocess.PIPE, check=True)
    pixels = np.frombuffer(result.stdout, dtype=np.uint8)
    actual = pixels[:4*w*h].reshape(h, w, 4)
    valid = pixels[4*w*h:].reshape(h, w).astype(bool)

    k = np.array([[profile["fx"], 0., profile["cx"]],
                  [0., profile["fy"], profile["cy"]], [0., 0., 1.]])
    d = np.asarray(profile["distortion"], dtype=float)
    u, v = cv2.initUndistortRectifyMap(k, d, None, k, (w, h), cv2.CV_32FC1)
    expected = cv2.remap(rgba, u, v, cv2.INTER_LINEAR)
    edge = np.minimum.reduce([u, v, w-1-u, h-1-v])
    common = valid & (edge >= 0)
    # Float32 maps can round coordinates lying exactly on the border.
    if not common.any() or np.any((valid != (edge >= 0)) & (abs(edge) > .001)):
        raise AssertionError("有效区域与 OpenCV 不符。")
    delta = cv2.absdiff(expected, actual)[common, :3]
    print(f"{path.name}  valid={common.sum()}/{w*h}  RGB MAE={delta.mean():.6f}"
          f"  p99={np.percentile(delta, 99):.0f}  max={delta.max()}")
    # OpenCV's INTER_LINEAR lookup rounds each fraction to 1/32 px. In two
    # dimensions allow up to 2 × 255/64 levels plus a final rounding level.
    if delta.max() > 9:
        raise AssertionError("像素差异超过双线性插值量化容差。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", required=True, type=Path)
    parser.add_argument("photos", nargs="+", type=Path)
    args = parser.parse_args()
    camera = json.loads(args.profile.read_text(encoding="utf8"))
    for photo in args.photos:
        check(camera, photo)
