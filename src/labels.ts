/**
 * Dimension labels: their text, where they go, and finding them again. Pure functions.
 *
 * Decisions (Matt, 2026-12-01 and 02):
 * - The label is normalised but keeps the kind of unit typed: inches only, ft + in, or mm.
 *   `24` gives `24in`, `1` ft `34` gives `3ft 10in`, and a whole number of feet reads `10ft`.
 *   Values are rounded to 2 decimal places, the same as Convert.
 * - It goes to the left of the middle of a line steeper than 45°, and above the middle of a
 *   flatter one. Text boxes can't be rotated (sn-plugin-lib's TextBox has no angle), so labels are
 *   horizontal.
 * - If that spot is taken by other ink or another label, the other side, then further along the
 *   line on either side (Matt, 2026-12-02): a label on another line can't be lassoed alone, which
 *   stops the page from being rescaled (0.7.2, "20in" on the 10in line).
 * - Setting a new length on a labelled line replaces its label.
 * - A page rescale puts labels back to their normal size.
 */
import {MM_PER_IN} from './geometry';
import type {Point} from './geometry';
import type {Entry} from './keypad';
import type {Unit} from './geometry';
import {fitsDrawingArea} from './pageLayout';
import type {Rect} from './pageLayout';

export type LabelKind = 'in' | 'ftin' | 'mm';

/** The label's font size, the same as the scale note's. */
export const LABEL_FONT = 30;
/** Its box height: the scale note's box is 42 px for font 30, with the text centred. */
export const LABEL_H = 42;
/**
 * Space between the line and the label's box. selectLine's lasso boxes reach 8 px from the line,
 * so they never catch a label. The box has about 18 px of padding inside it as well.
 */
export const LABEL_GAP = 12;
const LABEL_PAD = 20;

/** The kind of label an entry makes: mm units give mm; ft + in gives ft + in once ft was tapped. */
export function entryKind(e: Entry, unit: Unit): LabelKind {
  if (unit === 'mm') {
    return 'mm';
  }
  return e.ft !== null ? 'ftin' : 'in';
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** A label's text. `value` is in inches for 'in' and 'ftin', and in mm for 'mm'. */
export function labelText(value: number, kind: LabelKind): string {
  if (kind === 'mm') {
    return `${round2(value)}mm`;
  }
  if (kind === 'in') {
    return `${round2(value)}in`;
  }
  // Round first, so 119.999 in reads 10ft, not 9ft 12in.
  const hundredths = Math.round(value * 100);
  const ft = Math.floor(hundredths / 1200);
  const inches = (hundredths - ft * 1200) / 100;
  if (ft === 0) {
    return `${inches}in`;
  }
  return inches === 0 ? `${ft}ft` : `${ft}ft ${inches}in`;
}

const IN = /^(\d+(?:\.\d+)?)in$/;
const FTIN = /^(\d+)ft(?: (\d+(?:\.\d+)?)in)?$/;
const MM = /^(\d+(?:\.\d+)?)mm$/;

/** A label's kind and length in mm, or null if the text isn't a ToScale label. */
export function parseLabel(text: string | null | undefined): {kind: LabelKind; mm: number} | null {
  const t = (text || '').trim();
  let m = IN.exec(t);
  if (m) {
    return {kind: 'in', mm: Number(m[1]) * MM_PER_IN};
  }
  m = FTIN.exec(t);
  if (m) {
    return {kind: 'ftin', mm: (Number(m[1]) * 12 + (m[2] ? Number(m[2]) : 0)) * MM_PER_IN};
  }
  m = MM.exec(t);
  if (m) {
    return {kind: 'mm', mm: Number(m[1])};
  }
  return null;
}

/** A label rewritten in another kind (Convert), or null if the text isn't a label. */
export function convertLabel(text: string | null | undefined, to: LabelKind): string | null {
  const p = parseLabel(text);
  if (!p) {
    return null;
  }
  return labelText(to === 'mm' ? p.mm : p.mm / MM_PER_IN, to);
}

/** A label as Convert wrote it, and the exact length in mm it stands for: its text is rounded. */
export type ExactLabel = {text: string; mm: number};

/**
 * A label in another kind (Convert), a circle's keeping its "Ø", and the exact length it stands
 * for: `known`'s while the label still reads as Convert wrote it, so converting back gives the
 * label it was (25.5mm → 1in → 25.5mm); else its text's. Null if the text isn't a label.
 */
export function convertExact(text: string | null | undefined, to: LabelKind, known?: ExactLabel | null): {text: string; mm: number} | null {
  const t = (text || '').trim();
  const circle = t.startsWith('Ø');
  const p = parseLabel(circle ? t.slice(1) : t);
  if (!p) {
    return null;
  }
  const mm = known && known.text === t ? known.mm : p.mm;
  const out = labelText(to === 'mm' ? mm : mm / MM_PER_IN, to);
  return {text: circle ? `Ø${out}` : out, mm};
}

/**
 * The label box's width for its text at LABEL_FONT, generous so the text never wraps. Character
 * widths are the Nomad's sans font at 30 (the scale note "SCALE 1:48" is 152 px of ink).
 */
const CHAR_W: Record<string, number> = {f: 10, t: 10, i: 8, n: 17, m: 26, ' ': 9, '.': 9, 'Ø': 24};
const DIGIT_W = 17;
export function labelWidth(text: string): number {
  let w = 0;
  for (const c of text) {
    w += CHAR_W[c] ?? DIGIT_W;
  }
  return Math.ceil(w * 1.15) + 2 * LABEL_PAD;
}

export type LabelSide = 'left' | 'right' | 'above' | 'below';
export type LabelBox = {rect: Rect; align: number; side: LabelSide};

/** TextBox textAlign for each side: 0 left, 1 centre, 2 right (the scale note uses 2). */
export const ALIGN: Record<LabelSide, number> = {left: 2, right: 0, above: 1, below: 1};

function steep(a: Point, b: Point): boolean {
  return Math.abs(b.y - a.y) >= Math.abs(b.x - a.x);
}

function sidesFor(a: Point, b: Point): LabelSide[] {
  return steep(a, b) ? ['left', 'right'] : ['above', 'below'];
}

/**
 * The box beside the line at `t` along it (0.5 is the middle). It clears the line by `gap` over its
 * whole extent: across the box's height a sloping line moves sideways by (h / 2)·dx / dy, and
 * across its width a flat line rises by (w / 2)·dy / dx.
 */
function sideRect(a: Point, b: Point, w: number, h: number, gap: number, side: LabelSide, t = 0.5): Rect {
  const mx = a.x + (b.x - a.x) * t;
  const my = a.y + (b.y - a.y) * t;
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  let r: Rect;
  if (side === 'left' || side === 'right') {
    const clear = gap + (dy > 0 ? ((h / 2) * dx) / dy : 0);
    const left = side === 'left' ? mx - clear - w : mx + clear;
    r = {left, top: my - h / 2, right: left + w, bottom: my + h / 2};
  } else {
    const clear = gap + (dx > 0 ? ((w / 2) * dy) / dx : 0);
    const top = side === 'above' ? my - clear - h : my + clear;
    r = {left: mx - w / 2, top, right: mx + w / 2, bottom: top + h};
  }
  return {left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom)};
}

/**
 * Where a line's label goes: left of a steep line, above a flat one. If that runs off the drawing
 * area (a line near the page's left or top edge), the other side.
 */
export function placeLabel(a: Point, b: Point, text: string): LabelBox {
  const w = labelWidth(text);
  const sides = sidesFor(a, b);
  for (const side of sides) {
    const rect = sideRect(a, b, w, LABEL_H, LABEL_GAP, side);
    if (fitsDrawingArea(rect)) {
      return {rect, align: ALIGN[side], side};
    }
  }
  return {rect: sideRect(a, b, w, LABEL_H, LABEL_GAP, sides[0]), align: ALIGN[sides[0]], side: sides[0]};
}

/** Where along the line a label may slide to when the middle is taken, nearest the middle first. */
export const SLIDE_TS = [0.35, 0.65, 0.2, 0.8];

/**
 * Every spot a line's label may take, best first: the usual side's middle, the other side's
 * middle, then along the usual side and along the other. `prefer` makes the other side the usual
 * one, if it's one of the line's two.
 */
export function labelSpots(a: Point, b: Point, text: string, prefer?: LabelSide): LabelBox[] {
  const w = labelWidth(text);
  const sides = sidesFor(a, b);
  const [first, second] = prefer === sides[1] ? [sides[1], sides[0]] : sides;
  const at = (side: LabelSide, t: number): LabelBox => ({rect: sideRect(a, b, w, LABEL_H, LABEL_GAP, side, t), align: ALIGN[side], side});
  return [at(first, 0.5), at(second, 0.5), ...SLIDE_TS.map(t => at(first, t)), ...SLIDE_TS.map(t => at(second, t))];
}

/**
 * The first of labelSpots that is on the drawing area and that `isClear` accepts. If none is,
 * placeLabel's spot, with clear false.
 */
export function placeLabelClear(a: Point, b: Point, text: string, isClear: (r: Rect) => boolean, prefer?: LabelSide): {box: LabelBox; clear: boolean} {
  for (const box of labelSpots(a, b, text, prefer)) {
    if (fitsDrawingArea(box.rect) && isClear(box.rect)) {
      return {box, clear: true};
    }
  }
  return {box: placeLabel(a, b, text), clear: false};
}

/**
 * Whether a text box is this line's label: it sits beside the line where placeLabelClear can put
 * `text` (the middle or anywhere along the middle 80%), at `f` times the normal size (after a page
 * rescale before 0.6.0, which scaled the label with the drawing). Compared by the edge facing the
 * line, and the centre along it, so a hand-edited label still matches.
 */
export function isLabelOf(rect: Rect, text: string, a: Point, b: Point, f = 1): boolean {
  const tol = 6 * Math.max(1, f);
  const w = labelWidth(text) * f;
  const cx = (r: Rect) => (r.left + r.right) / 2;
  const cy = (r: Rect) => (r.top + r.bottom) / 2;
  return sidesFor(a, b).some(side => {
    // How far along the line the box's centre is.
    const across = side === 'left' || side === 'right';
    const span = across ? b.y - a.y : b.x - a.x;
    const t = span === 0 ? 0.5 : ((across ? cy(rect) - a.y : cx(rect) - a.x) / span);
    if (t < 0.1 || t > 0.9) {
      return false;
    }
    const e = sideRect(a, b, w, LABEL_H * f, LABEL_GAP * f, side, t);
    switch (side) {
      case 'left':
        return Math.abs(rect.right - e.right) <= tol && Math.abs(cy(rect) - cy(e)) <= tol;
      case 'right':
        return Math.abs(rect.left - e.left) <= tol && Math.abs(cy(rect) - cy(e)) <= tol;
      case 'above':
        return Math.abs(rect.bottom - e.bottom) <= tol && Math.abs(cx(rect) - cx(e)) <= tol;
      default:
        return Math.abs(rect.top - e.top) <= tol && Math.abs(cx(rect) - cx(e)) <= tol;
    }
  });
}

/**
 * A circle's diameter label (Matt, 2026-12-06): on a leader from the circle's edge, out at 45°
 * along a line from its centre, then a short flat shoulder, then "Ø6ft" beside the shoulder's end.
 * Diameters only, no radius. These are the diagonal's lengths tried, and the shoulder's; the box
 * starts LEADER_GAP past the shoulder (the note pads the text inside it a further 15 px).
 */
export const LEADER_PX = [36, 72];
export const SHOULDER_PX = 24;
const LEADER_GAP = 2;

/** A circle label's spot: its box, and its leader as points from the circle's edge out (tip, elbow, end). */
export type LeaderSpot = {box: LabelBox; path: Point[]};

/**
 * Every spot a circle's label may take, best first: up and right, up and left, down and right, down
 * and left, on the short leader, then on the long one. The box is right of a shoulder going right
 * (left-aligned), left of one going left (right-aligned), centred on it.
 */
export function leaderSpots(c: Point, r: number, text: string): LeaderSpot[] {
  const w = labelWidth(text);
  const k = Math.SQRT1_2;
  const out: LeaderSpot[] = [];
  for (const len of LEADER_PX) {
    for (const [ux, uy] of [
      [1, -1],
      [-1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const tip = {x: Math.round(c.x + ux * k * r), y: Math.round(c.y + uy * k * r)};
      const elbow = {x: Math.round(c.x + ux * k * (r + len)), y: Math.round(c.y + uy * k * (r + len))};
      const end = {x: elbow.x + ux * SHOULDER_PX, y: elbow.y};
      const top = end.y - LABEL_H / 2;
      const rect = ux > 0 ? {left: end.x + LEADER_GAP, top, right: end.x + LEADER_GAP + w, bottom: top + LABEL_H} : {left: end.x - LEADER_GAP - w, top, right: end.x - LEADER_GAP, bottom: top + LABEL_H};
      const side: LabelSide = ux > 0 ? 'right' : 'left';
      out.push({box: {rect, align: ALIGN[side], side}, path: [tip, elbow, end]});
    }
  }
  return out;
}

/**
 * A label box resized for `text` at the normal font, keeping the edge its text is aligned to (for
 * a label no longer beside its line, e.g. moved by hand).
 */
export function refitLabel(rect: Rect, align: number, text: string): Rect {
  const w = labelWidth(text);
  const cy = Math.round((rect.top + rect.bottom) / 2);
  const top = cy - LABEL_H / 2;
  const bottom = top + LABEL_H;
  if (align === 2) {
    return {left: rect.right - w, top, right: rect.right, bottom};
  }
  if (align === 0) {
    return {left: rect.left, top, right: rect.left + w, bottom};
  }
  const cx = Math.round((rect.left + rect.right) / 2);
  return {left: cx - Math.round(w / 2), top, right: cx - Math.round(w / 2) + w, bottom};
}
