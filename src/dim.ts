/**
 * Dim (Matt, 2026-12-06): what a typed length does to the drawing. Draft's Dim tool takes a tap on a
 * label; the length typed for it resizes what the label measures, and what is joined to that
 * follows. Pure functions on page px; the points they give are whole px, as the note stores them.
 *
 * - A line with one end joined (to another line, at its end or anywhere along it, or to a circle)
 *   keeps that end, and its open end moves.
 * - A line with both ends open, or both joined, changes about its middle. With both joined, what is
 *   joined at each end moves with that end, keeping its length and angle, and lines joined to what
 *   moved stretch to stay joined: a wall between two walls pushes them apart, and a side of a
 *   rectangle stretches the rectangle (the side opposite stretches, the other two move).
 * - A regular polygon (its label is a side) and a circle (its diameter) scale about their centre;
 *   lines that end on them stretch to stay on them.
 * - A door keeps its hinge, and its leaf scales about it. A door never stretches: one that would
 *   follow a line moves whole.
 */
import {Point, distance} from './geometry';

/** A line of the drawing, by a key the caller gives it. */
export type DimLine = {
  key: string;
  a: Point;
  b: Point;
  /** Drawn with Polygon: a square of them scales as a polygon, where a rectangle's stretches. */
  polygon?: boolean;
  /** A door's leaf, `a` its hinge: it scales about the hinge, and moves whole when it follows. */
  door?: boolean;
  /** Can't be changed (a dashed line already on the page): it joins what it touches, never moves. */
  fixed?: boolean;
};

export type DimCircle = {key: string; c: Point; r: number; fixed?: boolean};

/** Everything Dim may move or must keep joined to. */
export type DimWorld = {lines: DimLine[]; circles: DimCircle[]};

/** What happened to a line or circle: the one tapped (or its polygon) resized; others moved or stretched. */
export type DimHow = 'resized' | 'moved' | 'stretched';

export type LineChange = {key: string; a: Point; b: Point; how: DimHow};
export type CircleChange = {key: string; c: Point; r: number; how: DimHow};

/** A Dim's changes: the lines and circles that change, with where they go. */
export type DimEdit = {kind: 'line' | 'door' | 'polygon' | 'circle'; lines: LineChange[]; circles: CircleChange[]};

/** Ends this close are one point: the page's points read back a pixel or so out. */
export const END_PX = 3;
/** A point this close to a line or a circle's edge is on it. */
export const ON_PX = 3;
/** A polygon's sides and turns may differ this much (px or share of a side, and degrees). */
const SIDE_SLACK_PX = 2;
const SIDE_SLACK = 0.015;
const TURN_SLACK_DEG = 3;

const add = (p: Point, d: Point): Point => ({x: p.x + d.x, y: p.y + d.y});
const sub = (p: Point, q: Point): Point => ({x: p.x - q.x, y: p.y - q.y});
const times = (p: Point, k: number): Point => ({x: p.x * k, y: p.y * k});
const whole = (p: Point): Point => ({x: Math.round(p.x), y: Math.round(p.y)});
const same = (p: Point, q: Point) => p.x === q.x && p.y === q.y;

/** Round half away from zero, as geometry.ts's resizeLine does: opposite directions round alike. */
const away = (v: number) => Math.sign(v) * Math.round(Math.abs(v));
const wholeAway = (d: Point): Point => ({x: away(d.x), y: away(d.y)});

/** How far `p` is from the line from `a` to `b`. */
export function segDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** How `p` touches line L: at one of its ends, somewhere along it, or not at all. */
function touch(p: Point, L: DimLine): 'end' | 'on' | null {
  if (distance(p, L.a) <= END_PX || distance(p, L.b) <= END_PX) {
    return 'end';
  }
  return segDistance(p, L.a, L.b) <= ON_PX ? 'on' : null;
}

const onCircle = (p: Point, C: DimCircle) => Math.abs(distance(p, C.c) - C.r) <= ON_PX;

/** Whether `p`, an end of the line `skip`, is joined: to another line, at its end or along it, or to a circle. */
export function isJoined(w: DimWorld, p: Point, skip: string): boolean {
  return w.lines.some(M => M.key !== skip && touch(p, M) !== null) || w.circles.some(C => onCircle(p, C));
}

/** Line M with each end that touches one of `at` (within END_PX) moved by that one's delta; null if none does. */
function moveEnds(M: DimLine, at: {p: Point; d: Point}[]): {a: Point; b: Point} | null {
  const shift = (e: Point) => {
    const hit = at.find(x => distance(e, x.p) <= END_PX);
    return hit ? add(e, hit.d) : e;
  };
  const a = shift(M.a);
  const b = shift(M.b);
  return same(a, M.a) && same(b, M.b) ? null : {a, b};
}

/** A change for line M to (a, b): moved if its length and direction stayed, else stretched. */
function changeOf(M: DimLine, a: Point, b: Point): LineChange {
  const kept = same(sub(b, a), sub(M.b, M.a));
  return {key: M.key, a, b, how: kept ? 'moved' : 'stretched'};
}

/**
 * Line `key` made `lenPx` long (see the file's comment): about its joined end, or its middle, with
 * what's joined following when both ends are. Null if there's no such line or the length is under
 * a pixel.
 */
export function resizeLine(w: DimWorld, key: string, lenPx: number): DimEdit | null {
  const L = w.lines.find(x => x.key === key);
  const len = L ? distance(L.a, L.b) : 0;
  if (!L || len < 1 || !(lenPx >= 1)) {
    return null;
  }
  const u = times(sub(L.b, L.a), 1 / len);
  if (L.door) {
    // The hinge stays; the leaf scales about it.
    return {kind: 'door', lines: [{key, a: L.a, b: add(L.a, wholeAway(times(u, lenPx))), how: 'resized'}], circles: []};
  }
  const ja = isJoined(w, L.a, key);
  const jb = isJoined(w, L.b, key);
  let a: Point;
  let b: Point;
  if (ja && !jb) {
    a = L.a;
    b = add(L.a, wholeAway(times(u, lenPx)));
  } else if (jb && !ja) {
    b = L.b;
    a = sub(L.b, wholeAway(times(u, lenPx)));
  } else {
    const m = times(add(L.a, L.b), 0.5);
    a = whole(sub(m, times(u, lenPx / 2)));
    b = whole(add(m, times(u, lenPx / 2)));
  }
  const edit: DimEdit = {kind: 'line', lines: [{key, a, b, how: 'resized'}], circles: []};
  if (ja && jb) {
    follow(w, L, sub(a, L.a), sub(b, L.b), edit);
  }
  return edit;
}

/**
 * Both ends of L are joined and moved by dA and dB: what's joined at each end moves with it, and
 * lines joined to what moved stretch to stay joined. A line joined at both ends of L, or joined at
 * one and also to a line joined at the other (a triangle's), can't keep its length: only its end at
 * L moves. A fixed line or circle never moves.
 */
function follow(w: DimWorld, L: DimLine, dA: Point, dB: Point, edit: DimEdit) {
  const done = new Set<string>([L.key]);
  const movers: {M: DimLine; d: Point}[] = [];
  const atA = w.lines.filter(M => M.key !== L.key && !M.fixed && touch(L.a, M));
  const atB = w.lines.filter(M => M.key !== L.key && !M.fixed && touch(L.b, M));
  const linked = (M: DimLine, others: DimLine[]) => others.some(N => N !== M && (touch(M.a, N) || touch(M.b, N)));
  const ends = [
    {p: L.a, d: dA},
    {p: L.b, d: dB},
  ];
  const sides: [DimLine[], Point, DimLine[]][] = [
    [atA, dA, atB],
    [atB, dB, atA],
  ];
  for (const [list, d, others] of sides) {
    for (const M of list) {
      if (done.has(M.key)) {
        continue;
      }
      done.add(M.key);
      if (others.includes(M) || (!M.door && linked(M, others))) {
        const moved = moveEnds(M, ends);
        if (moved) {
          edit.lines.push(changeOf(M, moved.a, moved.b));
        }
        continue;
      }
      edit.lines.push({key: M.key, a: add(M.a, d), b: add(M.b, d), how: 'moved'});
      movers.push({M, d});
    }
  }
  const circles: {C: DimCircle; d: Point}[] = [];
  for (const C of w.circles) {
    const a = onCircle(L.a, C);
    const b = onCircle(L.b, C);
    if (!C.fixed && a !== b) {
      const d = a ? dA : dB;
      edit.circles.push({key: C.key, c: add(C.c, d), r: C.r, how: 'moved'});
      circles.push({C, d});
    }
  }
  // Lines joined to what moved: each end that touches a moved line (or a moved circle's edge or
  // centre) moves with it.
  for (const Z of w.lines) {
    if (done.has(Z.key) || Z.fixed) {
      continue;
    }
    const deltaAt = (e: Point): Point | null => {
      const m = movers.find(x => touch(e, x.M));
      if (m) {
        return m.d;
      }
      const c = circles.find(x => onCircle(e, x.C) || distance(e, x.C.c) <= END_PX);
      return c ? c.d : null;
    };
    const da = deltaAt(Z.a);
    const db = deltaAt(Z.b);
    if (!da && !db) {
      continue;
    }
    done.add(Z.key);
    if (Z.door) {
      const d = (da || db) as Point;
      edit.lines.push({key: Z.key, a: add(Z.a, d), b: add(Z.b, d), how: 'moved'});
      continue;
    }
    edit.lines.push(changeOf(Z, da ? add(Z.a, da) : Z.a, db ? add(Z.b, db) : Z.b));
  }
}

/** A closed ring of equal sides with equal turns: a regular polygon, as Polygon draws them. */
export type Polygon = {keys: string[]; corners: Point[]; centre: Point; side: number};

/** Direction from p to q, in radians. */
const heading = (p: Point, q: Point) => Math.atan2(q.y - p.y, q.x - p.x);

/** The turn from one heading to the next, in -π..π. */
function turnOf(from: number, to: number): number {
  let t = to - from;
  while (t > Math.PI) {
    t -= 2 * Math.PI;
  }
  while (t < -Math.PI) {
    t += 2 * Math.PI;
  }
  return t;
}

/**
 * The regular polygon line `key` is a side of, or null. Walks from corner to corner through the one
 * line as long as it at each corner, until it is back where it started; every turn must be the same
 * (360°/n), all one way. Four sides count only if all were drawn with Polygon: a square drawn with
 * Rect stretches like any rectangle. A polygon with a door or a fixed line in it isn't one.
 */
export function regularPolygon(w: DimWorld, key: string): Polygon | null {
  const L = w.lines.find(x => x.key === key);
  if (!L) {
    return null;
  }
  const side = distance(L.a, L.b);
  const slack = Math.max(SIDE_SLACK_PX, side * SIDE_SLACK);
  const ring: DimLine[] = [L];
  const corners: Point[] = [L.a];
  const turns: number[] = [];
  let from = L.a;
  let at = L.b;
  while (distance(at, L.a) > END_PX) {
    if (ring.length >= 12) {
      return null;
    }
    const here = at;
    const next = w.lines.filter(M => !ring.includes(M) && Math.abs(distance(M.a, M.b) - side) <= slack && (distance(M.a, here) <= END_PX || distance(M.b, here) <= END_PX));
    if (next.length !== 1) {
      return null;
    }
    const M = next[0];
    const far = distance(M.a, here) <= END_PX ? M.b : M.a;
    turns.push(turnOf(heading(from, here), heading(here, far)));
    corners.push(here);
    ring.push(M);
    from = here;
    at = far;
  }
  turns.push(turnOf(heading(from, at), heading(L.a, L.b)));
  const n = ring.length;
  if (n < 3 || (n === 4 && !ring.every(M => M.polygon)) || ring.some(M => M.door || M.fixed)) {
    return null;
  }
  const want = (2 * Math.PI) / n;
  const sign = Math.sign(turns[0]);
  const slackRad = (TURN_SLACK_DEG * Math.PI) / 180;
  if (!turns.every(t => Math.sign(t) === sign && Math.abs(Math.abs(t) - want) <= slackRad)) {
    return null;
  }
  const centre = times(
    corners.reduce((s, p) => add(s, p), {x: 0, y: 0}),
    1 / n,
  );
  const mean = ring.reduce((s, M) => s + distance(M.a, M.b), 0) / n;
  return {keys: ring.map(M => M.key), corners, centre, side: mean};
}

/** A side this near flat or upright, in degrees, is made exactly so when a polygon is rebuilt. */
const SQUARE_DEG = 1.5;

/**
 * The corners of polygon `poly` made again regular about its centre, with sides `sidePx` long and
 * turned as it was: on a circle, from the average of its corners' turns, and a side within
 * SQUARE_DEG of flat or upright made exactly so. Scaling its corners would scale their whole-pixel
 * error with them: a page hexagon given 10 mm sides got 10.16 and 9.89 mm ones (0.13.0).
 */
function regularCorners(poly: Polygon, sidePx: number): Point[] {
  const n = poly.corners.length;
  const step = (2 * Math.PI) / n;
  const angles = poly.corners.map(p => heading(poly.centre, p));
  const dir = Math.sign(turnOf(angles[0], angles[1])) || 1;
  let sx = 0;
  let sy = 0;
  angles.forEach((a, i) => {
    sx += Math.cos(a - dir * i * step);
    sy += Math.sin(a - dir * i * step);
  });
  let a0 = Math.atan2(sy, sx);
  const r = sidePx / (2 * Math.sin(Math.PI / n));
  const corner = (i: number) => add(poly.centre, {x: r * Math.cos(a0 + dir * i * step), y: r * Math.sin(a0 + dir * i * step)});
  const quarter = Math.PI / 2;
  let off = Infinity;
  for (let i = 0; i < n; i++) {
    const h = heading(corner(i), corner((i + 1) % n));
    const d = h - Math.round(h / quarter) * quarter;
    if (Math.abs(d) < Math.abs(off)) {
      off = d;
    }
  }
  if (Math.abs(off) <= (SQUARE_DEG * Math.PI) / 180) {
    a0 -= off;
  }
  return Array.from({length: n}, (_, i) => whole(corner(i)));
}

/**
 * Polygon `poly` made regular again about its centre with each side `sidePx` long (regularCorners).
 * Its corners move as one, so the sides stay joined; lines that end on a corner or a side stretch
 * to stay on it (a door moves whole, with its hinge).
 */
export function resizePolygon(w: DimWorld, poly: Polygon, sidePx: number): DimEdit | null {
  if (!(sidePx >= 1) || !(poly.side > 0)) {
    return null;
  }
  const f = sidePx / poly.side;
  const corners = regularCorners(poly, sidePx);
  const n = poly.corners.length;
  // A corner goes to its new corner, a point along a side as far along the new one, else it scales.
  const map = (p: Point): Point => {
    const k = poly.corners.findIndex(q => distance(p, q) <= END_PX);
    if (k >= 0) {
      return corners[k];
    }
    for (let i = 0; i < n; i++) {
      const a = poly.corners[i];
      const b = poly.corners[(i + 1) % n];
      if (segDistance(p, a, b) <= ON_PX) {
        const ab = sub(b, a);
        const t = ((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / (ab.x * ab.x + ab.y * ab.y);
        return whole(add(corners[i], times(sub(corners[(i + 1) % n], corners[i]), t)));
      }
    }
    return whole(add(poly.centre, times(sub(p, poly.centre), f)));
  };
  const edit: DimEdit = {kind: 'polygon', lines: [], circles: []};
  const keys = new Set(poly.keys);
  poly.keys.forEach((k, i) => {
    const M = w.lines.find(x => x.key === k) as DimLine;
    const p = poly.corners[i];
    const [ca, cb] = distance(M.a, p) <= END_PX ? [corners[i], corners[(i + 1) % n]] : [corners[(i + 1) % n], corners[i]];
    edit.lines.push({key: k, a: ca, b: cb, how: 'resized'});
  });
  const sides = poly.keys.map(k => w.lines.find(x => x.key === k) as DimLine);
  for (const Z of w.lines) {
    if (keys.has(Z.key) || Z.fixed) {
      continue;
    }
    const on = (e: Point) => sides.some(S => touch(e, S));
    const a = on(Z.a) ? map(Z.a) : Z.a;
    const b = on(Z.b) ? map(Z.b) : Z.b;
    if (same(a, Z.a) && same(b, Z.b)) {
      continue;
    }
    if (Z.door) {
      const d = same(a, Z.a) ? sub(b, Z.b) : sub(a, Z.a);
      edit.lines.push({key: Z.key, a: add(Z.a, d), b: add(Z.b, d), how: 'moved'});
    } else {
      edit.lines.push(changeOf(Z, a, b));
    }
  }
  return edit;
}

/**
 * Circle `key` given a diameter of `diaPx`, about its centre; lines that end on its edge stretch to
 * stay on it (a door moves whole).
 */
export function resizeCircle(w: DimWorld, key: string, diaPx: number): DimEdit | null {
  const C = w.circles.find(x => x.key === key);
  if (!C || !(diaPx >= 2) || !(C.r > 0)) {
    return null;
  }
  const r = diaPx / 2;
  const edit: DimEdit = {kind: 'circle', lines: [], circles: [{key, c: C.c, r, how: 'resized'}]};
  const map = (e: Point) => whole(add(C.c, times(sub(e, C.c), r / C.r)));
  for (const Z of w.lines) {
    if (Z.fixed) {
      continue;
    }
    const a = onCircle(Z.a, C) ? map(Z.a) : Z.a;
    const b = onCircle(Z.b, C) ? map(Z.b) : Z.b;
    if (same(a, Z.a) && same(b, Z.b)) {
      continue;
    }
    if (Z.door) {
      const d = same(a, Z.a) ? sub(b, Z.b) : sub(a, Z.a);
      edit.lines.push({key: Z.key, a: add(Z.a, d), b: add(Z.b, d), how: 'moved'});
    } else {
      edit.lines.push(changeOf(Z, a, b));
    }
  }
  return edit;
}

/** Whether every point of the edit is inside the drawing area (x < right, y < bottom, both ≥ 0). */
export function editFits(edit: DimEdit, right: number, bottom: number): boolean {
  const inside = (p: Point) => p.x >= 0 && p.y >= 0 && p.x < right && p.y < bottom;
  return edit.lines.every(c => inside(c.a) && inside(c.b)) && edit.circles.every(c => inside({x: c.c.x - c.r, y: c.c.y - c.r}) && inside({x: c.c.x + c.r, y: c.c.y + c.r}));
}

/** Whether any line the edit changes would be shorter than `minPx`. */
export function editCollapses(edit: DimEdit, minPx: number): boolean {
  return edit.lines.some(c => distance(c.a, c.b) < minPx);
}
