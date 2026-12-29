/**
 * YOLO detection labels for a single image, in class x_center y_center w h order.
 * The input limits bound memory use and the worst-case 12,497,500 comparisons.
 */
export const MAX_CHARS = 2_000_000; // UTF-16 code units, as measured by text.length
export const MAX_ROWS = 5_000; // Non-empty lines only

const EPS = 1e-12;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const FIELDS = ["x", "y", "w", "h"];

function decimal(token) {
  const n = Number(token);
  return Number.isFinite(n) && DECIMAL.test(token) ? n : null;
}

// Normalize both boxes by the same two scales before multiplying lengths.
// This preserves IoU even when a tiny box's unscaled area underflows to zero.
function overlap(a, b) {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  if (2 * dx >= a.w + b.w || 2 * dy >= a.h + b.h) return 0;
  const sx = Math.max(a.w, b.w);
  const sy = Math.max(a.h, b.h);
  const aw = a.w / sx, bw = b.w / sx;
  const ah = a.h / sy, bh = b.h / sy;
  const w = Math.min(aw, bw, (aw + bw) / 2 - dx / sx);
  const h = Math.min(ah, bh, (ah + bh) / 2 - dy / sy);
  const intersection = w * h;
  if (w <= 0 || h <= 0 || !intersection) return 0;
  return Math.min(1, intersection / (aw * ah + bw * bh - intersection));
}

/** Return intersection over union for center-based boxes, or 0 for invalid geometry. */
export function iou(a, b) {
  for (const box of [a, b]) {
    if (!box || !FIELDS.every(k => Number.isFinite(box[k])) || box.w <= 0 || box.h <= 0) return 0;
  }
  return overlap(a, b);
}
export { iou as IoU };

function parseLine(raw, line, classes) {
  const row = { line, raw, classId: null, x: null, y: null, w: null, h: null, issues: [] };
  const issue = (code, message) => row.issues.push({ line, code, message });
  // Stop at the first extra field, even for an accidentally pasted polygon.
  const tokens = raw.trim().split(/\s+/, 6);
  if (tokens.length !== 5) {
    issue("format", "检测标注应为 5 列，依次为类别、中心点 x 和 y、宽、高");
    return row;
  }

  const id = Number(tokens[0]);
  if (!/^[+-]?\d+$/.test(tokens[0]) || !Number.isSafeInteger(id)) {
    issue("class", "类别编号须为整数");
  } else {
    row.classId = id;
    if (id < 0 || (classes && (id >= classes.length || !classes[id].trim()))) {
      issue("class", classes ? "类别编号未在类别表中定义" : "类别编号不能为负数");
    }
  }

  FIELDS.forEach((key, i) => { row[key] = decimal(tokens[i + 1]); });
  const invalid = FIELDS.filter(k => row[k] === null);
  if (invalid.length) {
    issue("number", invalid.join("、") + " 需要填写有效数字");
  } else if (row.w <= 0 || row.h <= 0) {
    issue("size", "宽度和高度都必须大于 0");
  } else if (outside(row.x, row.w) || outside(row.y, row.h)) {
    issue("bounds", "检测框超出图像边界");
  }
  return row;
}

// A dataset comparison has no class name table. Validate the numeric ID and
// geometry without applying the single-image overlap review or dropping rows.
export function parseBox(raw, line) {
  return parseLine(raw, line, null);
}

function outside(center, size) {
  return center <= 0 || center >= 1 ||
    center - size / 2 < -EPS || center + size / 2 > 1 + EPS;
}

/**
 * Preserve original line numbers and text. Ignore blank lines. Keep the first
 * valid box in file order, comparing only against kept boxes of the same class.
 * Decisions belong to one immutable set of inputs and a specific pair of lines.
 * If keeping a box changes a later match, show that new pair for review.
 * RangeError is raised before any partial result can be returned.
 */
export function audit(text, classes, threshold = 0.85, decisions = new Map()) {
  if (typeof text !== "string") throw new TypeError("请传入标注文本");
  if (!Array.isArray(classes)) throw new TypeError("类别表应为字符串数组");
  for (const name of classes) {
    if (typeof name !== "string") throw new TypeError("类别名应为字符串");
  }
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
    throw new RangeError("IoU 阈值应大于 0 且不超过 1");
  }
  if (text.length > MAX_CHARS) throw new RangeError("标注文本过长，最多 200 万个 UTF-16 代码单元");

  const rows = [];
  const issues = [];
  const kept = new Map();
  let line = 0;
  let start = 0;
  // Walk line breaks without allocating an array for every empty line.
  for (const match of text.matchAll(/\r\n?|\n|$/g)) {
    const raw = text.slice(start, match.index);
    start = match.index + match[0].length;
    line++;
    if (!raw.trim()) continue;
    if (rows.length === MAX_ROWS) throw new RangeError("单张图片最多检查 5000 条非空标注");
    const row = parseLine(raw, line, classes);
    if (!row.issues.length) {
      const peers = kept.get(row.classId) ?? [];
      for (const peer of peers) {
        const score = overlap(row, peer);
        if (score >= threshold * (1 - EPS)) {
          row.issues.push({
            line,
            code: "duplicate",
            peerLine: peer.line,
            iou: score,
            message: `与第 ${peer.line} 行同类框重叠，IoU ${score.toFixed(3)}`,
          });
          const choice = decisions.get(line);
          if (choice?.peerLine === peer.line && ["keep", "exclude"].includes(choice.action)) {
            row.decision = choice.action;
          }
          break;
        }
      }
      if (included(row)) {
        peers.push(row);
        kept.set(row.classId, peers);
      }
    }
    rows.push(row);
    issues.push(...row.issues);
  }
  return { rows, issues };
}

/** Only a reviewed duplicate may override automatic exclusion. */
export function included(row) {
  return !row.issues.length ||
    (row.decision === "keep" && row.issues.length === 1 && row.issues[0].code === "duplicate");
}

export function reviewCounts(result) {
  const counts = {total: result.rows.length, exported: 0, pending: 0, kept: 0, excluded: 0};
  for (const row of result.rows) {
    if (included(row)) counts.exported++;
    if (row.decision === "keep") counts.kept++;
    else if (row.decision === "exclude") counts.excluded++;
    else if (row.issues.length) counts.pending++;
  }
  return counts;
}

/** Rebuild from the current result so stale decisions cannot reappear after undo. */
export function reviewChoices(result) {
  return new Map(result.rows.filter(r => r.decision).map(r =>
    [r.line, {peerLine: r.issues[0].peerLine, action: r.decision}]));
}

/** Return a new label file. Zero passing rows produce a valid empty file. */
export function cleaned(result) {
  return result.rows.filter(included).map(row => row.raw.trim() + "\n").join("");
}
