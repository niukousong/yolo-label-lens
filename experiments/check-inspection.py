"""Audit inspection CSVs against the published registration-only trials."""

import argparse
from collections import Counter
import csv
from pathlib import Path
from typing import NamedTuple


ROOT = Path(__file__).resolve().parent
ARMS = ("align", "local", "multi", "template", "combined")
BOARDS = ("pcb1", "pcb2", "pcb3", "pcb4")
BATCHES = ("first", "second")


class Trial(NamedTuple):
    aligned: int
    used: int
    truth: int
    candidates: int
    hit30: int
    hit50: int


def read_trials(path, published=False):
    """Preserve leading zeros in IDs and check each arm before aggregating."""
    expected = ("align",) if published else ARMS
    header = "board,kind,id,arm,aligned,used,truth,candidates,hit30,hit50"
    if published:
        header = header.replace("used", "lit")
    trials = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        if next(reader, None) != header.split(","):
            raise ValueError(f"{path}: unexpected CSV header")
        for row in reader:
            where = f"{path}:{reader.line_num}"
            if len(row) != 10:
                raise ValueError(f"{where}: expected 10 fields")
            board, kind, image, arm, *numbers = row
            if published and arm != "align":
                continue
            key = board, kind, image
            if board not in BOARDS or kind not in ("normal", "anomaly"):
                raise ValueError(f"{where}: invalid board or label")
            by_arm = trials.setdefault(key, {})
            if arm not in expected or arm in by_arm:
                raise ValueError(f"{where}: unknown or duplicate arm {arm!r} for {key}")
            if not all(s.isascii() and s.isdecimal() for s in numbers):
                raise ValueError(f"{where}: expected nonnegative integer counts")
            aligned, used, truth, candidates, hit30, hit50 = map(int, numbers)
            if published:
                if used != 0:
                    raise ValueError(f"{where}: published align unexpectedly includes lighting")
                used = 1  # The previous comparator used a single good reference.
            if aligned > 1 or (truth == 0) != (kind == "normal"):
                raise ValueError(f"{where}: inconsistent alignment flag or label")
            if not hit50 <= hit30 <= min(truth, candidates):
                raise ValueError(f"{where}: impossible one-to-one match counts")
            if used != 1 and not (arm in ("template", "combined") and 3 <= used <= 9):
                raise ValueError(f"{where}: invalid reference count for {arm}")
            by_arm[arm] = Trial(aligned, used, truth, candidates, hit30, hit50)
    for key, by_arm in trials.items():
        missing = set(expected) - by_arm.keys()
        if missing:
            raise ValueError(f"{path}: {key} missing {sorted(missing)}")
    counts = Counter((board, kind) for board, kind, _ in trials)
    if any(counts[b, k] != 16 for b in BOARDS for k in ("normal", "anomaly")):
        raise ValueError(f"{path}: expected 16 normals and 16 anomalies per board")
    return trials


def validate(paths):
    reference = {name: read_trials(ROOT / f"{name}.csv", published=True) for name in BATCHES}
    if reference["first"].keys() & reference["second"].keys():
        raise ValueError("published batches overlap")
    batches = {}
    for path in paths:
        rows = read_trials(path)
        batch = next((k for k, old in reference.items() if rows.keys() == old.keys()), None)
        if batch is None:
            raise ValueError(f"{path}: IDs or labels differ from both published batches")
        if batch in batches:
            raise ValueError(f"duplicate batch {batch}")
        for key, by_arm in rows.items():
            base = reference[batch][key]["align"]
            if by_arm["align"] != base:
                raise ValueError(f"{path}: {key} align drift, expected {base}, got {by_arm['align']}")
            for arm, trial in by_arm.items():
                if trial.truth != base.truth:
                    raise ValueError(f"{path}: {key} annotation count differs for {arm}")
        batches[batch] = rows
    return batches


def summarize(title, rows):
    normals = [arms for (_, kind, _), arms in rows.items() if kind == "normal"]
    anomalies = [arms for (_, kind, _), arms in rows.items() if kind == "anomaly"]
    truth = sum(arms["align"].truth for arms in anomalies)
    print(f"\n{title}   normal={len(normals)}   anomaly={len(anomalies)}   regions={truth}")
    print("arm       alerts  boxes  empty  noHit  fp30  fn30  hit30  hit50  new  cleared  better  worse")
    for arm in ARMS:
        hits = sum(a[arm].hit30 for a in anomalies)
        fp = sum(a[arm].candidates for a in rows.values()) - hits
        values = (
            sum(a[arm].candidates > 0 for a in normals),
            sum(a[arm].candidates for a in normals),
            sum(a[arm].candidates == 0 for a in anomalies),
            sum(a[arm].hit30 == 0 for a in anomalies),
            fp, truth - hits, hits, sum(a[arm].hit50 for a in anomalies),
            sum(a["align"].candidates == 0 < a[arm].candidates for a in normals),
            sum(a[arm].candidates == 0 < a["align"].candidates for a in normals),
            sum(a[arm].hit30 > a["align"].hit30 for a in anomalies),
            sum(a[arm].hit30 < a["align"].hit30 for a in anomalies),
        )
        widths = (8, 7, 7, 7, 6, 6, 7, 7, 5, 9, 8, 7)
        print(f"{arm:<8}" + "".join(f"{v:{w}}" for v, w in zip(values, widths)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path, nargs="*",
                        help="one or both inspection CSVs, otherwise use both in experiments/")
    args = parser.parse_args()
    try:
        batches = validate(args.csv or [ROOT / f"inspection-{name}.csv" for name in BATCHES])
    except (OSError, csv.Error, ValueError) as error:
        parser.error(str(error))
    merged = {key: arms for batch in batches.values() for key, arms in batch.items()}
    print(f"Validated {len(merged)} images × {len(ARMS)} arms against the published align rows.")
    print("alerts/boxes and new/cleared refer to normals. empty/noHit and better/worse refer to")
    print("anomalies. Paired changes are relative to align, better/worse by hit count at IoU 0.30.")
    if len(batches) > 1:
        summarize("combined batches", merged)
    for name, rows in batches.items():
        summarize(name, rows)
    for board in BOARDS:
        summarize(board, {k: v for k, v in merged.items() if k[0] == board})


if __name__ == "__main__":
    main()
