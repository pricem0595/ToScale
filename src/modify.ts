/**
 * Extend and Corner (0.16.0): where a line's end goes when it's extended, and what a corner does to
 * the two lines that make it. Pure functions on page px; the points they give are whole px, as the
 * note stores them.
 *
 * - Extend: the end nearer the tap goes on, straight, to the first line or circle ahead of it. One
 *   it touches already (within END_PX) doesn't count, so a second tap goes on to the next.
 * - Corner: the two lines nearest the tap whose meeting point (where they cross, or would if
 *   extended) is near it. Each keeps the part away from that point (of a line it crosses, the part
 *   on the tap's side) and ends at the corner: at the point itself (radius 0), where an arc of the
 *   radius meets it (Round: the arc as short straight chords), or the distance back along it
 *   (Chamfer: a line across).
 */
import {Point, distance} from './geometry';

/** A line by a key the caller gives it. */
export type ModLine = {key: string; a: Point; b: Point};

/** What an end can run into: lines and circles. */
export type Walls = {lines: {a: Point; b: Point}[]; circles: {c: Point; r: number}[]};

/** A wall this close ahead of an end (px) touches it already: Extend goes past it. */
export const END_PX = 3;
/** Lines turning less than this (radians) from each other make no corner. */
const MIN_TURN = 0.1;
/** Round's arc: a chord for about every this much turn (radians), each at least CHORD_PX long. */
const CHORD_TURN = (7.5 * Math.PI) / 180;
const CHORD_PX = 6;
/** What Corner leaves of a line at least (px): no shorter, as Dim's DIM_MIN_PX. */
export const CORNER_MIN_PX = 4;

const sub = (p: Point, q: Point): Point => ({x: p.x - q.x, y: p.y - q.y});
const add = (p: Point, q: Point): Point => ({x: p.x + q.x, y: p.y + q.y});
const times = (p: Point, k: number): Point => ({x: p.x * k, y: p.y * k});
const cross = (p: Point, q: Point) => p.x * q.y - p.y * q.x;
const dot = (p: Point, q: Point) => p.x * q.x + p.y * q.y;
const whole = (p: Point): Point => ({x: Math.round(p.x), y: Math.round(p.y)});
const unit = (p: Point): Point => times(p, 1 / Math.hypot(p.x, p.y));

/** How far `p` is from the line from `a` to `b`, and how far along it (px from `a`) its nearest point is. */
function nearest(p: Point, a: Point, b: Point): {d: number; t: number} {
  const len = distance(a, b);
  if (len === 0) {
    return {d: distance(p, a), t: 0};
  }
  const t = Math.max(0, Math.min(len, dot(sub(p, a), sub(b, a)) / len));
  return {d: distance(p, add(a, times(sub(b, a), t / len))), t};
}

/**
 * Of `lines`, the one nearest `p` within `reach` px, and which end Extend takes: the nearer one
 * (`b` true for its `b`). Null if none is that near.
 */
export function endNear<T extends ModLine>(lines: T[], p: Point, reach: number): {line: T; b: boolean} | null {
  let best: {line: T; b: boolean} | null = null;
  let bestD = reach;
  for (const L of lines) {
    const len = distance(L.a, L.b);
    const n = nearest(p, L.a, L.b);
    if (len >= 1 && n.d <= bestD) {
      bestD = n.d;
      best = {line: L, b: n.t > len / 2};
    }
  }
  return best;
}

/**
 * Where the end of the line `a`–`b` (its `b` end, if `fromB`) gets to going on straight: the first
 * of `walls` ahead of it, past END_PX, to the nearest whole pixel. Null if nothing is ahead.
 */
export function extendEnd(a: Point, b: Point, fromB: boolean, walls: Walls): Point | null {
  const e = fromB ? b : a;
  const o = fromB ? a : b;
  if (distance(e, o) < 1) {
    return null;
  }
  const u = unit(sub(e, o));
  let best = Infinity;
  for (const w of walls.lines) {
    const q = sub(w.b, w.a);
    const len = Math.hypot(q.x, q.y);
    const den = cross(u, q);
    if (len < 1 || Math.abs(den) < 1e-9) {
      continue; // a point, or parallel
    }
    const t = cross(sub(w.a, e), q) / den;
    const s = cross(sub(w.a, e), u) / den;
    const slack = 0.5 / len; // half a pixel past either end of the wall still meets it
    if (t > END_PX && s >= -slack && s <= 1 + slack && t < best) {
      best = t;
    }
  }
  for (const c of walls.circles) {
    const f = sub(e, c.c);
    const h = dot(u, f);
    const disc = h * h - (dot(f, f) - c.r * c.r);
    if (disc < 0) {
      continue;
    }
    const root = Math.sqrt(disc);
    for (const t of [-h - root, -h + root]) {
      if (t > END_PX && t < best) {
        best = t;
      }
    }
  }
  return best === Infinity ? null : whole(add(e, times(u, best)));
}

/**
 * One line of a corner: the line, the end it keeps (`far`), and whether that's its `a` end (the
 * other end, or the point it's cut at, goes to the corner).
 */
export type CornerSide<T extends ModLine = ModLine> = {line: T; far: Point; keepsA: boolean};

/** A corner: its two lines and the point where they meet, or would if extended (not rounded). */
export type Corner<T extends ModLine = ModLine> = {first: CornerSide<T>; second: CornerSide<T>; at: Point};

/** Where the lines through `p`–`q` and `r`–`s` cross, or null if they're within MIN_TURN of parallel. */
function crossing(p: Point, q: Point, r: Point, s: Point): Point | null {
  const u = sub(q, p);
  const v = sub(s, r);
  const den = cross(u, v);
  if (Math.abs(den) <= Math.sin(MIN_TURN) * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y)) {
    return null;
  }
  return add(p, times(u, cross(sub(r, p), v) / den));
}

/**
 * Which part of `L` a corner at `x` keeps: all of it, losing the end nearer `x`, when `x` is past
 * an end or within END_PX of one; else (they cross) the part on the side of `x` that `tap` is, or if
 * that isn't clear the longer part.
 */
function sideOf<T extends ModLine>(L: T, x: Point, tap: Point): CornerSide<T> {
  const len = distance(L.a, L.b);
  const u = times(sub(L.b, L.a), 1 / len);
  const tx = dot(sub(x, L.a), u);
  let keepsA: boolean;
  if (tx <= END_PX || tx >= len - END_PX) {
    keepsA = tx >= len / 2;
  } else {
    const tp = dot(sub(tap, L.a), u);
    keepsA = Math.abs(tp - tx) > 2 ? tp < tx : tx > len / 2;
  }
  return {line: L, far: keepsA ? L.a : L.b, keepsA};
}

/**
 * The corner a tap at `p` is for: of the pairs of `lines` both within `reach` px of `p`, turning
 * more than MIN_TURN from each other, the one whose meeting point is nearest `p`, within `hit` px of
 * it. Null if there's none.
 */
export function cornerAt<T extends ModLine>(lines: T[], p: Point, hit: number, reach: number): Corner<T> | null {
  const near = lines.filter(L => distance(L.a, L.b) >= 1 && nearest(p, L.a, L.b).d <= reach);
  let best: Corner<T> | null = null;
  let bestD = hit;
  for (let i = 0; i < near.length; i++) {
    for (let j = i + 1; j < near.length; j++) {
      const x = crossing(near[i].a, near[i].b, near[j].a, near[j].b);
      const d = x ? distance(x, p) : Infinity;
      if (x && d <= bestD) {
        bestD = d;
        best = {first: sideOf(near[i], x, p), second: sideOf(near[j], x, p), at: x};
      }
    }
  }
  return best;
}

/** How a corner is made: sharp (`size` 0), or Round with radius `size`, or Chamfer `size` back along each line. */
export type CornerHow = {chamfer: boolean; size: number};

/** A corner's change to one of its lines: where it goes now. */
export type CornerChange = {key: string; a: Point; b: Point};

/**
 * What making corner `k` does, `how` (sizes in px): its lines' new ends, kept in their direction
 * (lines that don't move are left out), and the new lines it adds: Round's chords, Chamfer's line
 * across. 'meets' if nothing changes (they meet there already); 'big' if a line would be left shorter
 * than CORNER_MIN_PX.
 */
export function makeCorner(k: Corner, how: CornerHow): {lines: CornerChange[]; added: {a: Point; b: Point}[]} | 'meets' | 'big' {
  const sides = [k.first, k.second];
  const u = sides.map(sd => unit(sub(sd.far, k.at)));
  const room = sides.map(sd => distance(sd.far, k.at));
  // The angle between the two lines' kept parts.
  const turn = Math.acos(Math.max(-1, Math.min(1, dot(u[0], u[1]))));
  const back = how.size <= 0 ? 0 : how.chamfer ? how.size : how.size / Math.tan(turn / 2);
  if (room.some(r => r - back < CORNER_MIN_PX)) {
    return 'big';
  }
  const exact = u.map(v => add(k.at, times(v, back)));
  const ends = exact.map(whole);
  const lines: CornerChange[] = [];
  sides.forEach((sd, i) => {
    const near = sd.keepsA ? sd.line.b : sd.line.a;
    if (near.x !== ends[i].x || near.y !== ends[i].y) {
      lines.push({key: sd.line.key, a: sd.keepsA ? sd.line.a : ends[i], b: sd.keepsA ? ends[i] : sd.line.b});
    }
  });
  const added: {a: Point; b: Point}[] = [];
  if (back > 0 && how.chamfer) {
    added.push({a: ends[0], b: ends[1]});
  } else if (back > 0) {
    // The arc's centre is on the bisector, the radius from each line; it sweeps the turn's supplement.
    const c = add(k.at, times(unit(add(u[0], u[1])), how.size / Math.sin(turn / 2)));
    const sweep = Math.PI - turn;
    const from = Math.atan2(exact[0].y - c.y, exact[0].x - c.x);
    const way = cross(sub(exact[0], c), sub(exact[1], c)) >= 0 ? 1 : -1;
    const n = Math.max(1, Math.min(Math.ceil(sweep / CHORD_TURN - 1e-9), Math.round((how.size * sweep) / CHORD_PX)));
    const pts: Point[] = [ends[0]];
    for (let i = 1; i < n; i++) {
      const t = from + (way * sweep * i) / n;
      pts.push(whole({x: c.x + how.size * Math.cos(t), y: c.y + how.size * Math.sin(t)}));
    }
    pts.push(ends[1]);
    for (let i = 0; i + 1 < pts.length; i++) {
      if (pts[i].x !== pts[i + 1].x || pts[i].y !== pts[i + 1].y) {
        added.push({a: pts[i], b: pts[i + 1]});
      }
    }
  }
  if (!lines.length && !added.length) {
    return 'meets';
  }
  return {lines, added};
}

/** A line within this many px of flat or upright counts as flat or upright (DraftView ALIGNED_PX). */
const ALIGNED_PX = 2;
/** Read-back error of a line's ends, px, plus this much of its length (DraftView READBACK_PX, STRETCH). */
const READBACK_PX = 1.2;
const STRETCH = 0.0015;

/**
 * A line's length in px for its label, as DraftView's tidyValue reads a line drawn: a flat or
 * upright line within read-back error of a whole number of `stepPx` is that many steps long, as its
 * whole-pixel ends can't be. Others keep their length: `px`, by default what their ends give.
 */
export function tidyLength(a: Point, b: Point, stepPx: number, px: number = distance(a, b)): number {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  if (!(stepPx > 0) || px < 1 || Math.min(dx, dy) > ALIGNED_PX) {
    return px;
  }
  const k = Math.round(px / stepPx);
  return k > 0 && Math.abs(px - k * stepPx) <= Math.min(READBACK_PX + STRETCH * px, 0.4 * stepPx) ? k * stepPx : px;
}
