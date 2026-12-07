/**
 * Draft's Select tool (0.14.0): what a tap or a box takes, and what goes with it. Pure functions;
 * flow.ts keeps the selection and makes the changes.
 *
 * Things are named by dim.ts's keys: `k<id>` a line or circle of the session, `p<n>` a page line,
 * `c<n>` a page circle, `f<n>` a page line Dim and Trim leave alone (a dashed line's dashes joined
 * up, or a door's leaf).
 */
import type {AreaShape} from './area';
import {segDistance} from './dim';
import {Point, distance} from './geometry';
import type {Rect} from './pageLayout';

/** Something Select can take: its key, the ink a tap finds it by, and its label's box if it has one. */
export type Pickable = {
  key: string;
  segs: {a: Point; b: Point}[];
  circles: {c: Point; r: number}[];
  label: Rect | null;
};

/** A tap this near a thing's ink takes it (as Dim's tap on a label). */
export const PICK_PX = 12;
/** A tap on a label, or this near its box, takes what it labels (when no ink is nearer than PICK_PX). */
const LABEL_PICK_PX = 4;
/** A shape's side this near a line, or a corner this near a circle, is on it. */
const ON_PX = 3;

/** How far `p` is from a thing's ink. */
function inkDistance(x: Pickable, p: Point): number {
  let d = Infinity;
  for (const q of x.segs) {
    d = Math.min(d, segDistance(p, q.a, q.b));
  }
  for (const c of x.circles) {
    d = Math.min(d, Math.abs(distance(p, c.c) - c.r));
  }
  return d;
}

const holds = (r: Rect, p: Point, pad = 0) =>
  p.x >= r.left - pad &&
  p.x <= r.right + pad &&
  p.y >= r.top - pad &&
  p.y <= r.bottom + pad;

/**
 * What a tap at `p` takes: the thing whose ink is nearest, within `px`; else the thing whose label
 * the tap is on; else null.
 */
export function pickAt(
  items: Pickable[],
  p: Point,
  px = PICK_PX,
): string | null {
  let best: string | null = null;
  let bestD = px;
  for (const x of items) {
    const d = inkDistance(x, p);
    if (d <= bestD) {
      bestD = d;
      best = x.key;
    }
  }
  if (best) {
    return best;
  }
  const on = items.find(x => x.label && holds(x.label, p, LABEL_PICK_PX));
  return on ? on.key : null;
}

/** The things wholly inside `r`: every line's ends, and every circle's edge. */
export function pickInside(items: Pickable[], r: Rect): string[] {
  const inside = (p: Point) => holds(r, p);
  return items
    .filter(
      x =>
        (x.segs.length || x.circles.length) &&
        x.segs.every(q => inside(q.a) && inside(q.b)) &&
        x.circles.every(
          c =>
            c.c.x - c.r >= r.left &&
            c.c.x + c.r <= r.right &&
            c.c.y - c.r >= r.top &&
            c.c.y + c.r <= r.bottom,
        ),
    )
    .map(x => x.key);
}

/** The rectangle with corners (x0, y0) and (x1, y1), either way round. */
export function boxOf(x0: number, y0: number, x1: number, y1: number): Rect {
  return {
    left: Math.min(x0, x1),
    top: Math.min(y0, y1),
    right: Math.max(x0, x1),
    bottom: Math.max(y0, y1),
  };
}

/** The selection with `key` taken out if it's in, else added. */
export function toggle(sel: string[], key: string): string[] {
  return sel.includes(key) ? sel.filter(k => k !== key) : [...sel, key];
}

/** The selection with `keys` added, in order, each once. */
export function union(sel: string[], keys: string[]): string[] {
  return [
    ...sel,
    ...keys.filter((k, i) => !sel.includes(k) && keys.indexOf(k) === i),
  ];
}

/**
 * Whether a closed shape (area.ts) is made of the selected lines and circles, so its area label goes
 * with them: every side lies along a selected line (its middle on it), or runs between two points
 * on one selected circle (an arc's chord). A circle's own shape needs that circle selected.
 */
export function shapeWithin(
  shape: AreaShape,
  segs: {a: Point; b: Point}[],
  circles: {c: Point; r: number}[],
): boolean {
  const onCircle = (p: Point, c: {c: Point; r: number}) =>
    Math.abs(distance(p, c.c) - c.r) <= ON_PX;
  if (shape.circle) {
    const sc = shape.circle;
    return circles.some(
      c => distance(c.c, sc.c) <= ON_PX && Math.abs(c.r - sc.r) <= ON_PX,
    );
  }
  const n = shape.corners.length;
  if (n < 3) {
    return false;
  }
  for (let i = 0; i < n; i++) {
    const p = shape.corners[i];
    const q = shape.corners[(i + 1) % n];
    const mid = {x: (p.x + q.x) / 2, y: (p.y + q.y) / 2};
    if (
      !segs.some(s => segDistance(mid, s.a, s.b) <= ON_PX) &&
      !circles.some(c => onCircle(p, c) && onCircle(q, c))
    ) {
      return false;
    }
  }
  return true;
}

/** `p` moved by `d`. */
export const moveBy = (p: Point, d: Point): Point => ({
  x: p.x + d.x,
  y: p.y + d.y,
});
