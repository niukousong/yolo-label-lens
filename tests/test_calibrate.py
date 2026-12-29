"""Run from the repository root with python -B -m unittest discover -s tests."""

import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np

from tools import calibrate as cal


SIZE, GRID = (640, 480), (9, 6)
K = np.array([[570., 0., 321.], [0., 568., 235.], [0., 0., 1.]])
DISTORTION = np.array([-.15, .06, -.001, .0008, 0.])
ANGLES = [(x, y, .03 * (i - 4)) for i, (x, y) in enumerate(
    [(-.25, .2), (.1, .3), (0, -.25), (.25, -.16), (-.3, -.2),
     (.22, .08), (.03, -.35), (-.16, .25), (.19, .30), (-.32, .1)])]


def projections():
    board = np.zeros((54, 3), np.float32)
    board[:, :2] = np.mgrid[:9, :6].T.reshape(-1, 2) - [4, 2.5]
    points = []
    for i, angle in enumerate(ANGLES):
        offset = np.array([i % 3 - 1., (i % 4 - 1.5) * .4, 12. + i % 2])
        points.append(cv2.projectPoints(board, np.array(angle), offset, K, DISTORTION)[0])
    return points


class CalibrationTests(unittest.TestCase):
    def test_known_camera_and_profile_schema(self):
        points = projections()
        profile = cal.solve(SIZE, GRID, 20., points + [None, points[0][::-1]])
        self.assertEqual((profile["model"], profile["version"]), ("opencv-pinhole", 1))
        self.assertEqual((profile["width"], profile["height"]), SIZE)
        self.assertEqual((profile["views"], profile["skipped"], profile["repeated"]), (10, 1, 1))
        self.assertGreater(profile["coverage"], .2)
        self.assertLess(profile["rms"], .001)
        for name, value in zip(["fx", "fy", "cx", "cy"], [570, 568, 321, 235]):
            self.assertAlmostEqual(profile[name], value, delta=.05)
        np.testing.assert_allclose(profile["distortion"], DISTORTION, atol=.0001)
        self.assertEqual(json.loads(json.dumps(profile, allow_nan=False)), profile)

    def test_corner_detection(self):
        squares = (np.indices((7, 10)).sum(0) % 2 * 255).astype(np.uint8)
        board = np.pad(squares.repeat(35, 0).repeat(35, 1), 45, constant_values=255)
        self.assertEqual(cal.detect(board, GRID).shape, (54, 1, 2))
        self.assertIsNone(cal.detect(np.full_like(board, 128), GRID))

    def test_repeated_or_tiny_views_are_not_counted(self):
        points = projections()
        repeated = [points[0] + i * .1 for i in range(14)]
        for inputs in [points[:7], repeated, [p * .1 for p in points]]:
            with self.assertRaisesRegex(ValueError, "有效视角"):
                cal.solve(SIZE, GRID, 1., inputs)

    def test_small_union_and_parallel_poses_rejected(self):
        with self.assertRaisesRegex(ValueError, "覆盖率"):
            cal.solve(SIZE, GRID, 1., [p * .45 for p in projections()])
        with self.assertRaisesRegex(ValueError, "视角"):
            cal.validate_fit(SIZE, K, DISTORTION, [np.zeros(3)] * 10, .1, .1)

    def test_distortion_folding_and_bad_fits_rejected(self):
        bad = np.array([-1., 0., 0., 0., 0.])
        for coeffs, rms, worst in [(bad, .1, .1), (DISTORTION, 1.5, 1.8),
                                   (DISTORTION, .4, 3.), (DISTORTION, np.nan, .2)]:
            with self.assertRaises(ValueError):
                cal.validate_fit(SIZE, K, coeffs, np.array(ANGLES), rms, worst)

    def test_severe_crop_rejected_before_browser_import(self):
        with self.assertRaisesRegex(ValueError, "有效画面"):
            cal.validate_fit(SIZE, K, [5., 0., 0., 0., 0.], np.array(ANGLES), .1, .1)

    def test_mixed_resolutions_rejected_even_for_skipped_frames(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(cal, "detect", return_value=None):
            for i in range(8):
                frame = np.zeros((100 + i, 120), np.uint8)
                self.assertTrue(cv2.imwrite(str(Path(tmp) / f"{i}.png"), frame))
            with redirect_stderr(io.StringIO()), self.assertRaisesRegex(ValueError, "分辨率"):
                cal.load_views(Path(tmp), GRID)

    def test_cli_no_input_paths_in_output_or_overwrite_on_error(self):
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            out = Path(tmp) / "camera.json"
            args = ["--input", tmp, "--cols", "9", "--rows", "6",
                    "--square-mm", "10", "--output", str(out)]
            with self.assertRaises(SystemExit):
                cal.main(args)
            self.assertFalse(out.exists())
            with patch.object(cal, "load_views", return_value=(SIZE, projections())):
                cal.main(args)
            original = out.read_text(encoding="utf-8")
            self.assertNotIn(tmp, original)
            self.assertEqual(json.loads(original)["views"], 10)
            with self.assertRaises(SystemExit):
                cal.main(args)
            self.assertEqual(out.read_text(encoding="utf-8"), original)

    def test_held_out_views_do_not_enter_fit_and_repeats_fail(self):
        with tempfile.TemporaryDirectory() as tmp, redirect_stdout(io.StringIO()) as log, redirect_stderr(io.StringIO()):
            out = Path(tmp) / "verified.json"
            args = ["--input", tmp, "--cols", "9", "--rows", "6", "--square-mm", "1",
                    "--output", str(out), "--holdout", "2"]
            points = projections()
            with patch.object(cal, "load_views", return_value=(SIZE, points[:8] + points[:2])):
                with self.assertRaises(SystemExit):
                    cal.main(args)
            self.assertFalse(out.exists())
            with patch.object(cal, "load_views", return_value=(SIZE, points)):
                cal.main(args)
            self.assertIn("留出图 2", log.getvalue())
            self.assertEqual(json.loads(out.read_text(encoding="utf-8")),
                             cal.solve(SIZE, GRID, 1., points[:8]))


if __name__ == "__main__":
    unittest.main()
