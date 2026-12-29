"""Offline chessboard calibration for Label Lens. Requires OpenCV and NumPy."""

import argparse
import json
import math
from pathlib import Path
import sys

import cv2
import numpy as np


MIN_VIEWS = 8
FORMATS = {".png", ".jpg", ".jpeg", ".webp"}


def detect(gray, pattern):
    """Use subpixel corners. The legacy detector can recover some missed boards."""
    ok, points = cv2.findChessboardCornersSB(gray, pattern, cv2.CALIB_CB_NORMALIZE_IMAGE)
    if ok:
        return points
    ok, points = cv2.findChessboardCorners(gray, pattern)
    if not ok:
        return None
    stop = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 40, 0.001)
    return cv2.cornerSubPix(gray, points, (5, 5), (-1, -1), stop)


def load_views(folder, pattern):
    files = sorted(p for p in folder.iterdir() if p.is_file() and p.suffix.lower() in FORMATS)
    if not MIN_VIEWS <= len(files) <= 120:
        raise ValueError("请选择含 8 到 120 张标定照片的目录。")
    size, corners = None, []
    for i, path in enumerate(files, 1):
        if not 0 < path.stat().st_size <= 12 * 1024 * 1024:
            raise ValueError(f"第 {i} 张为空或超过 12 MiB。")
        gray = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if gray is None:
            raise ValueError(f"第 {i} 张无法读取。")
        height, width = gray.shape
        if width * height > 2_000_000 or max(width, height) > 4096:
            raise ValueError(f"第 {i} 张超出浏览器支持的 200 万像素或 4096 像素长边限制。")
        if size and size != (width, height):
            raise ValueError(f"第 {i} 张照片的分辨率或方向与首张不一致。")
        size = (width, height)
        points = detect(gray, pattern)
        if points is None:
            print(f"跳过第 {i} 张，未找到完整棋盘。", file=sys.stderr)
        corners.append(points)
    return size, corners


def select_views(size, pattern, corners):
    """Deduplicate by geometry, including reversed corner ordering."""
    width, height = size
    cols, rows = pattern
    used = np.zeros((height, width), np.uint8)
    accepted = []
    skipped = repeated = 0
    threshold = (0.006 * math.hypot(width, height)) ** 2
    for points in corners:
        if points is None:
            skipped += 1
            continue
        grid = np.asarray(points, np.float32).reshape(rows, cols, 2)
        if not np.isfinite(grid).all():
            raise ValueError("角点包含无效坐标。")
        hull = cv2.convexHull(grid.reshape(-1, 2))
        if cv2.contourArea(hull) < 0.02 * width * height:
            skipped += 1
            continue
        alternatives = [grid, grid[::-1, ::-1]]
        if rows == cols:
            alternatives.extend([np.rot90(grid), np.rot90(grid, 3)])
        if any(np.mean(np.sum((other - prev) ** 2, axis=2)) <= threshold
               for prev in accepted for other in alternatives):
            repeated += 1
            continue
        accepted.append(grid)
        cv2.fillConvexPoly(used, np.rint(hull).astype(np.int32), 1)
    if len(accepted) < MIN_VIEWS:
        raise ValueError(f"有效视角仅 {len(accepted)} 个，跳过 {skipped} 张，近重复 {repeated} 张。"
                         f"请补拍至至少 {MIN_VIEWS} 个不同视角。")
    coverage = float(used.mean())
    if coverage < 0.20:
        raise ValueError(f"覆盖率只有 {coverage:.1%}，请向四角移动标定板并补拍。")
    return [a.reshape(-1, 1, 2).copy() for a in accepted], coverage, skipped, repeated


def validate_fit(size, matrix, coeffs, rotations, rms, worst):
    width, height = size
    if not np.isfinite(np.r_[matrix.ravel(), coeffs, rms, worst]).all():
        raise ValueError("标定结果含非有限值，请重拍。")
    fx, fy = matrix[0, 0], matrix[1, 1]
    if not (0.2 * max(size) < min(fx, fy) <= max(fx, fy) < 5 * max(size)
            and 0 < matrix[0, 2] < width and 0 < matrix[1, 2] < height):
        raise ValueError("焦距或主点异常。检查内角点行列数并增加不同倾角。")
    if rms > 1 or worst > 2:
        raise ValueError(f"重投影误差过高。整体 {rms:.3f} px，单张最大 {worst:.3f} px。")
    normals = np.array([cv2.Rodrigues(r)[0][:, 2] for r in rotations])
    normals[normals[:, 2] < 0] *= -1
    # A board that only translates or rotates in its own plane gives little
    # information about focal length. Require tilt diversity around both axes.
    spread = np.linalg.svd(normals[:, :2] - normals[:, :2].mean(0),
                           compute_uv=False) / math.sqrt(len(normals))
    if spread[0] < 0.08 or spread[1] < 0.03:
        raise ValueError("视角变化不足，请分别绕水平轴和竖直轴倾斜棋盘补拍。")
    # The Brown model can fit the board but fold outside its measured area.
    # Check the analytic Jacobian at a grid of ideal, normalized image points.
    x, y = np.meshgrid((np.linspace(0, width - 1, 65) - matrix[0, 2]) / fx,
                       (np.linspace(0, height - 1, 65) - matrix[1, 2]) / fy)
    k1, k2, p1, p2, k3 = coeffs
    r2 = x*x + y*y
    radial = 1 + r2 * (k1 + r2 * (k2 + r2*k3))
    slope = 2 * (k1 + r2 * (2*k2 + r2 * 3*k3))
    xx = radial + x*x*slope + 2*p1*y + 6*p2*x
    xy = x*y*slope + 2*p1*x + 2*p2*y
    yy = radial + y*y*slope + 6*p1*y + 2*p2*x
    if np.any(xx <= 0) or np.any(xx*yy - xy*xy <= 0.05):
        raise ValueError("畸变映射存在折叠或过度压缩风险，请补拍画面边角。")
    u = fx * (x*radial + 2*p1*x*y + p2*(r2 + 2*x*x)) + matrix[0, 2]
    v = fy * (y*radial + 2*p2*x*y + p1*(r2 + 2*y*y)) + matrix[1, 2]
    inside = (u >= -.001) & (v >= -.001) & (u <= width-.999) & (v <= height-.999)
    if inside.mean() < .6:
        raise ValueError("校正后有效画面不足 60%，请核实镜头和拍摄参数。")


def board_points(pattern, square_mm):
    cols, rows = pattern
    board = np.zeros((rows * cols, 3), np.float32)
    board[:, :2] = np.mgrid[:cols, :rows].T.reshape(-1, 2) * square_mm
    return board


def solve(size, pattern, square_mm, corners):
    views, coverage, skipped, repeated = select_views(size, pattern, corners)
    board = board_points(pattern, square_mm)
    # Limit extrapolation near the image boundary for small calibration sets.
    fit = cv2.calibrateCameraExtended([board] * len(views), views, size, None, None,
                                      flags=cv2.CALIB_FIX_K3)
    rms, matrix, distortion, rotations = fit[:4]
    worst = float(fit[-1].max())
    coeffs = distortion.reshape(5)
    validate_fit(size, matrix, coeffs, rotations, rms, worst)
    return dict(version=1, model="opencv-pinhole", width=size[0], height=size[1],
                fx=float(matrix[0, 0]), fy=float(matrix[1, 1]),
                cx=float(matrix[0, 2]), cy=float(matrix[1, 2]),
                distortion=coeffs.tolist(), rms=rms, views=len(views), coverage=coverage,
                maxViewRms=worst, skipped=skipped, repeated=repeated)


def verify(profile, pattern, square_mm, views):
    """Refit only board pose per held-out photo, never the camera parameters."""
    matrix = np.array([[profile["fx"], 0., profile["cx"]],
                       [0., profile["fy"], profile["cy"]], [0., 0., 1.]])
    board = board_points(pattern, square_mm)
    for i, points in enumerate(views, 1):
        errors = []
        for distortion in (np.zeros(5), np.array(profile["distortion"])):
            ok, rot, pos = cv2.solvePnP(board, points, matrix, distortion)
            if not ok:
                raise ValueError(f"留出图 {i} 无法求解棋盘位姿。")
            projected = cv2.projectPoints(board, rot, pos, matrix, distortion)[0]
            error = float(np.sqrt(np.mean(np.sum((projected - points) ** 2, axis=-1))))
            errors.append(error)
        print(f"留出图 {i} 重投影 RMS，零畸变 {errors[0]:.3f} px，"
              f"标定模型 {errors[1]:.3f} px。")
        if not np.isfinite(errors).all() or errors[1] > 2:
            raise ValueError("留出图误差异常，请复核棋盘和拍摄设置。")


def main(argv=None):
    parser = argparse.ArgumentParser(description="从多视角棋盘格照片生成 Label Lens 相机标定参数。")
    parser.add_argument("--input", type=Path, required=True, help="标定照片目录")
    parser.add_argument("--cols", type=int, required=True, help="每行内角点数")
    parser.add_argument("--rows", type=int, required=True, help="内角点行数")
    parser.add_argument("--square-mm", type=float, required=True, help="单格边长，单位 mm")
    parser.add_argument("--holdout", type=int, default=0, help="按文件名排序后留出末尾 N 张复核")
    parser.add_argument("--output", type=Path, required=True, help="新建的 JSON 文件路径")
    args = parser.parse_args(argv)
    if not (3 <= args.cols <= 40 and 3 <= args.rows <= 40):
        parser.error("内角点列数和行数须在 3 到 40 之间。")
    if not 0.001 <= args.square_mm <= 10000:
        parser.error("请填写有效的单格边长（0.001 至 10000 mm）。")
    if args.output.suffix.lower() != ".json" or args.output.exists():
        parser.error("请指定一个尚不存在的 .json 输出文件。")
    try:
        pattern = (args.cols, args.rows)
        size, corners = load_views(args.input, pattern)
        count = len(corners) - args.holdout
        if args.holdout < 0 or count < MIN_VIEWS:
            raise ValueError("留出数量不能为负，且须保留至少 8 张照片用于拟合。")
        profile = solve(size, pattern, args.square_mm, corners[:count])
        if args.holdout:
            all_views, *_ = select_views(size, pattern, corners)
            if len(all_views) != profile["views"] + args.holdout:
                raise ValueError("留出图缺少足够大的完整棋盘或与其他照片近重复。")
            verify(profile, pattern, args.square_mm, all_views[-args.holdout:])
        text = json.dumps(profile, indent=2, allow_nan=False) + "\n"
        with args.output.open("x", encoding="utf-8") as stream:
            stream.write(text)
    except (OSError, ValueError, cv2.error, np.linalg.LinAlgError) as exc:
        parser.error(str(exc))
    print(f"有效视角 {profile['views']}，跳过 {profile['skipped']}，近重复 {profile['repeated']}。"
          f"角点区域覆盖率 {profile['coverage']:.1%}。")
    print(f"重投影 RMS {profile['rms']:.3f} px，单张最大 {profile['maxViewRms']:.3f} px。")
    print(f"已生成 {size[0]} × {size[1]} 相机参数。请用同一机位的独立照片复核。")


if __name__ == "__main__":
    main()
