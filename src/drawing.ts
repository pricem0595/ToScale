/**
 * The page's drawing as ToScale reads it (labelOps.readDrawing): its straight lines, all its ink as
 * segments, and its text boxes, each ToScale label matched to its line. Pure functions only: where
 * a label goes so it stays clear of ink and other labels, which label belongs to which line, and
 * the part of a text box a lasso can take without catching ink.
 */
import {Point, pxPerMm} from './geometry';
import {ALIGN, LABEL_H, LabelBox, LabelSide, isLabelOf, labelWidth, parseLabel, placeLabel, placeLabelClear, refitLabel} from './labels';
import {Rect, fitsDrawingArea} from './pageLayout';

/** A stretch of ink: a line, or a piece of a shape or pen stroke, `w` px wide when known. */
export type Seg = {start: Point; end: Point; w?: number};

/**
 * Page px of ink per unit of a line's penWidth (or an element's thickness). The SDK doesn't give
 * the unit; on the Nomad a penWidth-800 line showed 8 px of ink (screenshot, 2026-12-02), and
 * settings.checks logs the widths it reads, to check this against.
 */
export const PX_PER_PEN_WIDTH = 0.01;

/** Ink width in page px from a penWidth or thickness, 0 when there's none. */
export const inkPx = (penWidth: unknown): number => Math.max(0, Number(penWidth) || 0) * PX_PER_PEN_WIDTH;

/** A text box in the drawing: a ToScale label (with its line), or other text. */
export type PageText = {text: string; rect: Rect; align: number; label: boolean; line: Seg | null};

/**
 * ink: the extent of everything but text, null on a page with no drawing. lines: the straight
 * lines. marks: all the ink as segments (lines, polygon sides, pen strokes), to tell what text
 * touches.
 */
export type Drawing = {ink: Rect | null; lines: Seg[]; marks: Seg[]; texts: PageText[]};

/**
 * Whether a stretch of ink reaches within `pad` px of a box, allowing for its width: the lasso
 * catches a line whose ink only touches the box (0.7.4: an 8 px line 1.5 px from a label's edge
 * blocked its lift though its middle missed the box).
 */
export function inkHits(s: Seg, r: Rect, pad = 0): boolean {
  return segHitsRect(s, r, pad + (s.w ?? 0) / 2);
}

/** How far apart two segments' ends are, either way round. */
function segGap(a: Seg, b: Seg): number {
  const d = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y);
  return Math.min(Math.max(d(a.start, b.start), d(a.end, b.end)), Math.max(d(a.start, b.end), d(a.end, b.start)));
}

/** The index of the line on the page that is `s` (within `tol` px at both ends), or -1. */
export function findSeg(s: Seg, lines: Seg[], tol = 6): number {
  let best = -1;
  let gap = tol;
  lines.forEach((l, i) => {
    const g = segGap(s, l);
    if (g <= gap) {
      best = i;
      gap = g;
    }
  });
  return best;
}

const SIDE_OF_ALIGN: Record<number, LabelSide> = {0: 'right', 1: 'above', 2: 'left'};

/** Where a label goes: beside its line, or (a stray label) refitted about its aligned edge. */
export function labelBoxFor(t: PageText, text: string, line: Seg | null, rect: Rect): LabelBox {
  if (line) {
    return placeLabel(line.start, line.end, text);
  }
  return {rect: refitLabel(rect, t.align, text), align: t.align, side: SIDE_OF_ALIGN[t.align] ?? 'left'};
}

/** Whether a segment passes through a box grown by `pad` (Liang–Barsky clipping). */
export function segHitsRect(s: Seg, r: Rect, pad = 0): boolean {
  const x0 = s.start.x;
  const y0 = s.start.y;
  const dx = s.end.x - x0;
  const dy = s.end.y - y0;
  const p = [-dx, dx, -dy, dy];
  const q = [x0 - (r.left - pad), r.right + pad - x0, y0 - (r.top - pad), r.bottom + pad - y0];
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) {
        return false;
      }
      continue;
    }
    const t = q[i] / p[i];
    if (p[i] < 0) {
      if (t > t1) {
        return false;
      }
      t0 = Math.max(t0, t);
    } else {
      if (t < t0) {
        return false;
      }
      t1 = Math.min(t1, t);
    }
  }
  return true;
}

/** Whether two boxes overlap by more than 2 px both ways. */
function overlap(a: Rect, b: Rect): boolean {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
}

/** A spot test for a label: clear of every mark (3 px) and of every box in `taken`. */
export function clearOf(marks: Seg[], taken: Rect[]): (r: Rect) => boolean {
  return r => !marks.some(s => inkHits(s, r, 3)) && !taken.some(o => overlap(o, r));
}

export type Placed = {box: LabelBox; clear: boolean};

const segLength = (s: Seg) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);

/** How far a box is from a segment: 0 when the segment crosses it. */
export function rectSegDistance(r: Rect, s: Seg): number {
  if (segHitsRect(s, r)) {
    return 0;
  }
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const toRect = (p: Point) => Math.hypot(p.x - clamp(p.x, r.left, r.right), p.y - clamp(p.y, r.top, r.bottom));
  const dx = s.end.x - s.start.x;
  const dy = s.end.y - s.start.y;
  const len2 = dx * dx + dy * dy;
  const toSeg = (p: Point) => {
    const t = len2 ? clamp(((p.x - s.start.x) * dx + (p.y - s.start.y) * dy) / len2, 0, 1) : 0;
    return Math.hypot(p.x - (s.start.x + t * dx), p.y - (s.start.y + t * dy));
  };
  const corners = [
    {x: r.left, y: r.top},
    {x: r.right, y: r.top},
    {x: r.left, y: r.bottom},
    {x: r.right, y: r.bottom},
  ];
  return Math.min(toRect(s.start), toRect(s.end), ...corners.map(toSeg));
}

/** How near its line a label moved by hand must stay to still count as its label. */
export const LOOSE_NEAR = 2 * LABEL_H;

/**
 * Each text's line, for the page's labels (null for other text). Best first:
 * 1. beside a line where ToScale puts labels (labels.isLabelOf), and the line is the length the
 *    label gives at the page's scale (2in at 1:5 is 120 px);
 * 2. the nearest line of that length within LOOSE_NEAR px: a label moved by hand (Matt,
 *    2026-12-02), or put further out (spotFor). Settled nearest pair first across the page;
 * 3. beside a line where ToScale puts labels, whatever its length (a line resized by hand since).
 * Each line gets one label. Without a scale (no note) only 3 applies. Position alone isn't enough
 * when there's a scale: on 0.7.5's 1:20 page, "10in" below a short flat line also sat where an
 * upright 2ft line's label goes, took that line, and left the 2ft label without one.
 */
export function matchLabels(texts: {text: string; rect: Rect}[], lines: Seg[], scaleN: number | null, pageWidth: number): (Seg | null)[] {
  const out: (Seg | null)[] = texts.map(() => null);
  const taken = new Set<Seg>();
  const give = (i: number, l: Seg) => {
    out[i] = l;
    taken.add(l);
  };
  const parsed = texts.map(x => parseLabel(x.text));
  const ppm = pxPerMm(pageWidth);
  const fits = (i: number, l: Seg): boolean => {
    const p = parsed[i];
    if (!p || !scaleN) {
      return false;
    }
    const want = (p.mm / scaleN) * ppm;
    return Math.abs(segLength(l) - want) <= Math.max(4, want * 0.03); // lengths drift a little: hand edits, the 0.1% insert stretch
  };
  const beside = (i: number, l: Seg) => isLabelOf(texts[i].rect, texts[i].text, l.start, l.end);
  const labels = texts.map((_, i) => i).filter(i => parsed[i]);

  for (const i of labels) {
    const l = lines.find(x => !taken.has(x) && beside(i, x) && fits(i, x));
    if (l) {
      give(i, l);
    }
  }
  const pairs: {i: number; l: Seg; d: number}[] = [];
  for (const i of labels) {
    if (out[i]) {
      continue;
    }
    for (const l of lines) {
      if (!taken.has(l) && fits(i, l)) {
        const d = rectSegDistance(texts[i].rect, l);
        if (d <= LOOSE_NEAR) {
          pairs.push({i, l, d});
        }
      }
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  for (const {i, l} of pairs) {
    if (!out[i] && !taken.has(l)) {
      give(i, l);
    }
  }
  for (const i of labels) {
    if (!out[i]) {
      const l = lines.find(x => !taken.has(x) && beside(i, x));
      if (l) {
        give(i, l);
      }
    }
  }
  return out;
}

const NEAR_STEP = 16;

/**
 * Where a line's label goes. The first clear spot of labels.labelSpots, beside the line at the
 * usual gap; else the clear box nearest the line, within LOOSE_NEAR px, further out or past an end
 * (Matt, 2026-12-02: at 1:10 a 2in line is 60 px, shorter than its label, with a line off each
 * end), as long as it is nearer this line than any other of the same length, so matchLabels gives
 * it back to this line. Else the usual spot, not clear. `marks` is all the page's ink, this line's
 * included.
 */
export function spotFor(line: Seg, text: string, isClear: (r: Rect) => boolean, marks: Seg[], prefer?: LabelSide): Placed {
  const usual = placeLabelClear(line.start, line.end, text, isClear, prefer);
  if (usual.clear) {
    return usual;
  }
  const w = labelWidth(text);
  const h = LABEL_H;
  const len = segLength(line);
  const tol = Math.max(4, len * 0.03);
  const own = findSeg(line, marks, 3);
  const twins = marks.filter((s, i) => i !== own && Math.abs(segLength(s) - len) <= tol);
  const mid = {x: (line.start.x + line.end.x) / 2, y: (line.start.y + line.end.y) / 2};
  // Box centres no further than LOOSE_NEAR from the line, plus half the box.
  const rx = LOOSE_NEAR + w / 2;
  const ry = LOOSE_NEAR + h / 2;
  const spots: {rect: Rect; d: number; key: number}[] = [];
  for (let x = Math.min(line.start.x, line.end.x) - rx; x <= Math.max(line.start.x, line.end.x) + rx; x += NEAR_STEP) {
    for (let y = Math.min(line.start.y, line.end.y) - ry; y <= Math.max(line.start.y, line.end.y) + ry; y += NEAR_STEP) {
      const left = Math.round(x - w / 2);
      const top = Math.round(y - h / 2);
      const rect = {left, top, right: left + w, bottom: top + h};
      const d = rectSegDistance(rect, line);
      if (d >= 4 && d <= LOOSE_NEAR - 2) {
        spots.push({rect, d, key: d + 0.25 * Math.hypot(x - mid.x, y - mid.y)});
      }
    }
  }
  spots.sort((a, b) => a.key - b.key);
  for (const s of spots) {
    if (fitsDrawingArea(s.rect) && isClear(s.rect) && !twins.some(t => rectSegDistance(s.rect, t) <= s.d)) {
      const side = sideOf(s.rect, line);
      return {box: {rect: s.rect, align: ALIGN[side], side}, clear: true};
    }
  }
  return usual;
}

/** Which side of the line a box is on, seen from the nearest point of the line. */
function sideOf(r: Rect, s: Seg): LabelSide {
  const c = {x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2};
  const dx = s.end.x - s.start.x;
  const dy = s.end.y - s.start.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((c.x - s.start.x) * dx + (c.y - s.start.y) * dy) / len2)) : 0;
  const ox = c.x - (s.start.x + t * dx);
  const oy = c.y - (s.start.y + t * dy);
  if (Math.abs(ox) >= Math.abs(oy)) {
    return ox < 0 ? 'left' : 'right';
  }
  return oy < 0 ? 'above' : 'below';
}

/** How far inside a text box its lasso starts, as ToScale has lassoed labels since 0.6. */
export const LIFT_INSET = 2;
/** The smallest lasso box ToScale trusts to catch a text box. */
export const LIFT_MIN = 12;

/**
 * The largest part of `r` that no ink comes within `pad` px of, at least LIFT_MIN px each way, or
 * null. Candidate edges come from the boxes round the ink crossing `r`; each candidate is checked
 * against the ink itself, so a slanted line only costs the box it really crosses.
 */
export function clearPart(r: Rect, marks: Seg[], pad = 2): Rect | null {
  const crossing = marks.filter(s => inkHits(s, r, pad));
  if (!crossing.length) {
    return r;
  }
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const lefts = [r.left];
  const rights = [r.right];
  const tops = [r.top];
  const bottoms = [r.bottom];
  for (const s of crossing) {
    const e = (s.w ?? 0) / 2 + pad + 1;
    lefts.push(clamp(Math.max(s.start.x, s.end.x) + e, r.left, r.right));
    rights.push(clamp(Math.min(s.start.x, s.end.x) - e, r.left, r.right));
    tops.push(clamp(Math.max(s.start.y, s.end.y) + e, r.top, r.bottom));
    bottoms.push(clamp(Math.min(s.start.y, s.end.y) - e, r.top, r.bottom));
  }
  let best: Rect | null = null;
  let area = 0;
  for (const left of lefts) {
    for (const right of rights) {
      if (right - left < LIFT_MIN) {
        continue;
      }
      for (const top of tops) {
        for (const bottom of bottoms) {
          const a = (right - left) * (bottom - top);
          if (bottom - top < LIFT_MIN || a <= area) {
            continue;
          }
          const c = {left: Math.ceil(left), top: Math.ceil(top), right: Math.floor(right), bottom: Math.floor(bottom)};
          if (!crossing.some(s => inkHits(s, c, pad))) {
            best = c;
            area = a;
          }
        }
      }
    }
  }
  return best;
}

/**
 * The box to lasso a text box by: just inside it, or, where ink crosses it, the largest part no
 * ink reaches (a line through a label kept it from being lassoed alone, since the lasso
 * takes ink over text, so the page couldn't be rescaled). Null when no part is clear.
 */
export function liftBox(r: Rect, marks: Seg[]): Rect | null {
  return clearPart({left: r.left + LIFT_INSET, top: r.top + LIFT_INSET, right: r.right - LIFT_INSET, bottom: r.bottom - LIFT_INSET}, marks);
}
