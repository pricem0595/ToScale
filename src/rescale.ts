/**
 * Which scales a page can be changed to, and where its text goes when it is. Matt, 2026-12-02:
 * the settings grey out a scale only when the page can't take it. Pure, so Jest tests it, and the
 * same functions that predict a rescale place the text when one is done.
 *
 * A rescale (labelOps.resizeKeepingText) lifts every text box off the drawing, lassoes everything
 * left and resizes the lasso box about the template's origin (pageLayout.ORIGIN; line widths scale
 * with it), then puts
 * each text box back at its own size: a label beside its line where the page shows it now, other
 * text centred where the drawing moved it.
 *
 * Where the lines land is measured, not predicted. The note app's mapping is close to exact but
 * not always: once (0.6.8, page 13, ×2) lines came out 8 px from the prediction and ×2.03 wide.
 *
 * A page can't take a scale when:
 * - 'nofit': the drawing, resized about the origin, would run off the page, under the toolbar or
 *   under the bottom bar (pageLayout.contentFits; pageScale.resizeDrawing refuses it then);
 * - 'tiny': a line would come out shorter than ToScale draws one (MIN_LINE_PX);
 * - 'crowded': a label would find no clear spot beside its line (planTexts), other text would
 *   land on ink or overlap more than it does now. A lasso on a text box that ink runs through takes
 *   the ink and not the text (0.6.3, page 6 at 1:100), so that page could never be rescaled again;
 * - 'stuck': ink already runs through a text box, so it can't be lifted off for any scale.
 */
import {MIN_LINE_PX, Point, pxPerMm} from './geometry';
import {ALIGN, LABEL_H, LabelBox, LabelSide, isLabelOf, labelWidth, parseLabel, placeLabel, placeLabelClear, refitLabel} from './labels';
import {BAR_TOP, ORIGIN, Rect, TOOLBAR_LEFT, contentFits, fitsDrawingArea} from './pageLayout';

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

/** A text box in the drawing as a rescale sees it: a ToScale label (with its line), or other text. */
export type PlanText = {text: string; rect: Rect; align: number; label: boolean; line: Seg | null};

/**
 * What a rescale works on. ink: the extent of everything but text. lines: the straight lines.
 * marks: all the ink as segments (lines, polygon sides, pen strokes), to tell what text touches.
 */
export type Drawing = {ink: Rect | null; lines: Seg[]; marks: Seg[]; texts: PlanText[]};

/**
 * The note app's lasso box round the ink, centred on it and never under 180 × 180 however small
 * the drawing. Its padding was 7–15 px a side in twelve 0.6.x resizes (wider round thicker lines).
 * Not used to judge fit since 0.7.2 (pageLayout.contentFits); kept as the measured model, should
 * the note app turn out to refuse a lasso box resized off the page.
 */
export const LASSO_PAD = 9;
export const LASSO_PAD_MAX = 15;
export const LASSO_MIN = 180;

export function lassoBoxAround(ink: Rect, pad = LASSO_PAD): Rect {
  const w = Math.max(LASSO_MIN, ink.right - ink.left + 2 * pad);
  const h = Math.max(LASSO_MIN, ink.bottom - ink.top + 2 * pad);
  const left = Math.round((ink.left + ink.right - w) / 2);
  const top = Math.round((ink.top + ink.bottom - h) / 2);
  return {left, top, right: left + w, bottom: top + h};
}

/** Where a point goes in a resize: x' = ax + sx·x, y' = ay + sy·y. */
export type Move = {ax: number; sx: number; ay: number; sy: number};

/** A resize by f about the point (ox, oy). */
export const moveAbout = (ox: number, oy: number, f: number): Move => ({ax: ox * (1 - f), sx: f, ay: oy * (1 - f), sy: f});

/**
 * The resize the page shows: the drawing's extent before and after it. An extent under 20 px
 * across (a single upright or flat line) can't measure the scale that way, so f stands in.
 */
export function measuredMove(before: Rect, after: Rect, f: number): Move {
  const bw = before.right - before.left;
  const bh = before.bottom - before.top;
  const sx = bw >= 20 ? (after.right - after.left) / bw : f;
  const sy = bh >= 20 ? (after.bottom - after.top) / bh : f;
  return {ax: after.left - sx * before.left, sx, ay: after.top - sy * before.top, sy};
}

export const movePoint = (p: Point, m: Move): Point => ({x: m.ax + m.sx * p.x, y: m.ay + m.sy * p.y});
export const moveSeg = (s: Seg, m: Move): Seg =>
  s.w === undefined
    ? {start: movePoint(s.start, m), end: movePoint(s.end, m)}
    : {start: movePoint(s.start, m), end: movePoint(s.end, m), w: s.w * Math.abs(m.sx)}; // widths scale too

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

/** Keep a box on the drawing area, moving it (not resizing it) if it would run off. */
export function keepOnPage(r: Rect, pageWidth: number): Rect {
  const w = r.right - r.left;
  const h = r.bottom - r.top;
  const left = Math.max(0, Math.min(r.left, Math.min(pageWidth, TOOLBAR_LEFT) - w));
  const top = Math.max(0, Math.min(r.top, BAR_TOP - h));
  return {left: Math.round(left), top: Math.round(top), right: Math.round(left + w), bottom: Math.round(top + h)};
}

const SIDE_OF_ALIGN: Record<number, LabelSide> = {0: 'right', 1: 'above', 2: 'left'};

/** Where a label goes: beside its line, or (a stray label) refitted about its aligned edge. */
export function labelBoxFor(t: PlanText, text: string, line: Seg | null, rect: Rect): LabelBox {
  if (line) {
    return placeLabel(line.start, line.end, text);
  }
  return {rect: refitLabel(rect, t.align, text), align: t.align, side: SIDE_OF_ALIGN[t.align] ?? 'left'};
}

/**
 * Where a lifted text box goes back, at its own size (Matt: text doesn't change size). After a
 * move, a label goes beside its line (`line`, as the page shows it, else its line moved by `m`)
 * and other text keeps its box with the centre moved. Without one (the resize didn't happen),
 * where it was.
 */
export function textBoxAfter(t: PlanText, m: Move | null, pageWidth: number, line: Seg | null = null): LabelBox {
  if (!m) {
    return {rect: t.rect, align: t.align, side: SIDE_OF_ALIGN[t.align] ?? 'left'};
  }
  const c = movePoint({x: (t.rect.left + t.rect.right) / 2, y: (t.rect.top + t.rect.bottom) / 2}, m);
  const w = t.rect.right - t.rect.left;
  const h = t.rect.bottom - t.rect.top;
  const centred = {left: c.x - w / 2, top: c.y - h / 2, right: c.x + w / 2, bottom: c.y + h / 2};
  const box: LabelBox = t.label
    ? labelBoxFor(t, t.text, line ?? (t.line ? moveSeg(t.line, m) : null), centred)
    : {rect: centred, align: t.align, side: SIDE_OF_ALIGN[t.align] ?? 'left'};
  return {...box, rect: keepOnPage(box.rect, pageWidth)};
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

/**
 * The text boxes ink runs through. ToScale lassoes a text box 2 px inside its edge and ink reaches
 * a couple of px either side of its centre line, so `pad` 1 matches what blocks a lift. After a
 * move, `pad` 3 also keeps text from landing hard against a line.
 */
export function crossedTexts(marks: Seg[], rects: Rect[], pad = 1): number[] {
  return rects.map((r, i) => (marks.some(s => inkHits(s, r, pad)) ? i : -1)).filter(i => i >= 0);
}

/** Pairs of text boxes overlapping by more than 2 px both ways. */
export function overlaps(rects: Rect[]): number {
  let n = 0;
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) {
        n++;
      }
    }
  }
  return n;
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

/**
 * Where each text box goes back after the move `m`, at its own size: the plan the rescale check
 * judges and the rescale then follows. Other text first, centred where the drawing moved it;
 * then each label beside its line (`lineOf`: as the page shows it, or as predicted), at the first
 * spot clear of the ink (`marks`, after the move) and of the boxes placed before it. Without a
 * move, everything where it was. In the order of `texts`.
 */
export function planTexts(
  texts: PlanText[],
  m: Move | null,
  pageWidth: number,
  marks: Seg[],
  lineOf: (t: PlanText) => Seg | null,
): Placed[] {
  if (!m) {
    return texts.map(t => ({box: textBoxAfter(t, null, pageWidth), clear: true}));
  }
  const out: (Placed | null)[] = texts.map(() => null);
  const taken: Rect[] = [];
  texts.forEach((t, i) => {
    if (!t.label || !lineOf(t)) {
      const box = textBoxAfter(t, m, pageWidth);
      out[i] = {box, clear: !marks.some(s => inkHits(s, box.rect, 3))};
      taken.push(box.rect);
    }
  });
  texts.forEach((t, i) => {
    const line = t.label ? lineOf(t) : null;
    if (line) {
      const p = spotFor(line, t.text, clearOf(marks, taken), marks);
      out[i] = p;
      taken.push(p.box.rect);
    }
  });
  return out as Placed[];
}

/** The text ink runs through now, if any: while there is, no rescale can lift it off. */
export function stuckText(d: Drawing): string | null {
  const stuck = d.texts.find(t => !liftBox(t.rect, d.marks));
  return stuck ? stuck.text : null;
}

export type ScaleCheck = 'current' | 'ok' | 'nofit' | 'tiny' | 'crowded' | 'stuck';

const segLength = (s: Seg) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);

/** Whether the page can go from 1:fromN to 1:toN (see the top of this file). */
export function checkScale(d: Drawing, fromN: number, toN: number, pageWidth: number): ScaleCheck {
  if (toN === fromN) {
    return 'current';
  }
  if (stuckText(d) !== null) {
    return 'stuck';
  }
  if (!d.ink) {
    return 'ok'; // nothing to resize: the text stays where it is
  }
  const f = fromN / toN;
  if (!contentFits(d.ink, f)) {
    return 'nofit';
  }
  if (d.lines.some(l => segLength(l) * f < MIN_LINE_PX)) {
    return 'tiny';
  }
  const plan = planAt(d, f, pageWidth);
  // Other text keeps its place relative to the drawing, so it mustn't come to overlap more.
  const others = d.texts.map((t, i) => (t.label && t.line ? null : i)).filter((i): i is number => i !== null);
  const before = overlaps(others.map(i => d.texts[i].rect));
  if (plan.some(p => !p.clear) || overlaps(others.map(i => plan[i].box.rect)) > before) {
    return 'crowded';
  }
  return 'ok';
}

/** The check for every scale offered, keyed by N. */
export function checkScales(d: Drawing, fromN: number, scales: number[], pageWidth: number): Record<number, ScaleCheck> {
  const out: Record<number, ScaleCheck> = {};
  for (const n of scales) {
    out[n] = checkScale(d, fromN, n, pageWidth);
  }
  return out;
}

/** Where the page's text would go with the drawing at `f` times its size about the origin. */
export function planAt(d: Drawing, f: number, pageWidth: number): Placed[] {
  const m = moveAbout(ORIGIN.x, ORIGIN.y, f);
  const marks = d.marks.map(s => moveSeg(s, m));
  return planTexts(d.texts, m, pageWidth, marks, t => (t.line ? moveSeg(t.line, m) : null));
}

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
    return Math.abs(segLength(l) - want) <= Math.max(4, want * 0.03); // lengths drift a little through rescales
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
export function spotFor(line: Seg, text: string, isClear: (r: Rect) => boolean, marks: Seg[]): Placed {
  const usual = placeLabelClear(line.start, line.end, text, isClear);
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
 * ink reaches (Phase 5: a line through a label kept it from being lassoed alone, since the lasso
 * takes ink over text, so the page couldn't be rescaled). Null when no part is clear.
 */
export function liftBox(r: Rect, marks: Seg[]): Rect | null {
  return clearPart({left: r.left + LIFT_INSET, top: r.top + LIFT_INSET, right: r.right - LIFT_INSET, bottom: r.bottom - LIFT_INSET}, marks);
}
