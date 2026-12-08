/**
 * Area (section 11): the closed shape round a point, and its area. Pure functions on page px.
 *
 * The lines are made a plane graph: each is split where another crosses it or ends on it, and ends
 * within JOIN_PX are one corner. The shape round the point is the face of that graph it falls in:
 * found by casting a ray right from the point to the nearest line, then walking round, turning as
 * far right as the lines allow at each corner, back to the start. A circle round the point counts
 * too; the smaller of the two wins. Lines that stick into a shape (a door's leaf, half a wall) are
 * walked down and back, adding nothing.
 */
import type {Point} from './geometry';

export type AreaSeg = {a: Point; b: Point};
export type AreaCircle = {c: Point; r: number};

/** The shape round a point: its corners (a circle has none), its area in px², and where its middle is. */
export type AreaShape = {corners: Point[]; px2: number; centre: Point; circle?: AreaCircle};

/** Ends and crossings this close are one corner. */
export const JOIN_PX = 3;
/** A walk round longer than this many corners is given up. */
const MAX_STEPS = 4000;

/**
 * The plane graph of `segs`: its corners, and each corner's neighbours. A line is split at every
 * crossing with another, and wherever another's end lies on it.
 */
export function planeGraph(segs: AreaSeg[]): {pts: Point[]; next: number[][]} {
  const pts: Point[] = [];
  const corner = (p: Point): number => {
    for (let i = 0; i < pts.length; i++) {
      if (Math.abs(pts[i].x - p.x) <= JOIN_PX && Math.abs(pts[i].y - p.y) <= JOIN_PX) {
        return i;
      }
    }
    pts.push({x: p.x, y: p.y});
    return pts.length - 1;
  };
  const cuts: number[][] = segs.map(() => [0, 1]);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1) {
      continue;
    }
    const len = Math.sqrt(len2);
    for (let j = 0; j < segs.length; j++) {
      if (i === j) {
        continue;
      }
      const o = segs[j];
      // The other's ends on this line.
      for (const p of [o.a, o.b]) {
        const t = ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / len2;
        const off = Math.abs((p.x - s.a.x) * dy - (p.y - s.a.y) * dx) / len;
        if (off <= JOIN_PX && t * len > JOIN_PX && (1 - t) * len > JOIN_PX) {
          cuts[i].push(t);
        }
      }
      // Where they cross.
      const ex = o.b.x - o.a.x;
      const ey = o.b.y - o.a.y;
      const den = dx * ey - dy * ex;
      if (Math.abs(den) > 1e-9) {
        const qx = o.a.x - s.a.x;
        const qy = o.a.y - s.a.y;
        const t = (qx * ey - qy * ex) / den;
        const u = (qx * dy - qy * dx) / den;
        if (t > 0 && t < 1 && u > 0 && u < 1) {
          cuts[i].push(t);
        }
      }
    }
  }
  const next: number[][] = [];
  const link = (p: number, q: number) => {
    if (p === q) {
      return;
    }
    next[p] = next[p] || [];
    next[q] = next[q] || [];
    if (!next[p].includes(q)) {
      next[p].push(q);
      next[q].push(p);
    }
  };
  segs.forEach((s, i) => {
    const ts = [...new Set(cuts[i])].sort((p, q) => p - q);
    let prev = -1;
    for (const t of ts) {
      const k = corner({x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t});
      if (prev >= 0) {
        link(prev, k);
      }
      prev = k;
    }
  });
  for (let i = 0; i < pts.length; i++) {
    next[i] = next[i] || [];
  }
  return {pts, next};
}

/** Twice the signed area of a ring of points, in screen px (y down): positive when clockwise on screen. */
function area2(ring: Point[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a;
}

/** Whether `p` is inside the ring (even-odd). */
export function insideRing(p: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** The middle of a ring by area (its centroid), or the mean of its corners if it has no area. */
function centroid(ring: Point[]): Point {
  const a = area2(ring);
  if (Math.abs(a) < 1e-6) {
    const n = ring.length || 1;
    return {x: ring.reduce((s, p) => s + p.x, 0) / n, y: ring.reduce((s, p) => s + p.y, 0) / n};
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const f = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  return {x: cx / (3 * a), y: cy / (3 * a)};
}

/**
 * The face of the lines' plane graph that `p` falls in, as its ring of corners, or null if `p`
 * isn't closed in. Each edge a ray right from `p` meets, nearest first, is walked both ways, turning
 * as far right as the lines allow at each corner (so the face walked is on the right); the first
 * walk that comes round clockwise on screen, with `p` inside, is the face's outline. Walks round
 * the outside of a shape inside it (a table in a room) go anticlockwise, or leave `p` out, so the
 * ray goes on to the room's walls; what's inside a face isn't taken from its area.
 */
export function faceAt(segs: AreaSeg[], p: Point): Point[] | null {
  const {pts, next} = planeGraph(segs);
  const hits: {x: number; u: number; v: number}[] = [];
  for (let u = 0; u < pts.length; u++) {
    for (const v of next[u]) {
      const a = pts[u];
      const b = pts[v];
      if (v < u || a.y > p.y === b.y > p.y) {
        continue;
      }
      const x = a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (x > p.x) {
        hits.push({x, u, v});
      }
    }
  }
  hits.sort((h, k) => h.x - k.x);
  const walk = (u0: number, v0: number): Point[] | null => {
    const ring: Point[] = [];
    let u = u0;
    let v = v0;
    for (let step = 0; step < MAX_STEPS; step++) {
      ring.push(pts[u]);
      // At v, coming from u: the edge turning furthest right, back the way it came only at a dead end.
      const back = Math.atan2(pts[u].y - pts[v].y, pts[u].x - pts[v].x);
      let pick = u;
      let pickTurn = Infinity;
      for (const w of next[v]) {
        if (w === u) {
          continue;
        }
        let turn = back - Math.atan2(pts[w].y - pts[v].y, pts[w].x - pts[v].x);
        while (turn <= 0) {
          turn += 2 * Math.PI;
        }
        while (turn > 2 * Math.PI) {
          turn -= 2 * Math.PI;
        }
        if (turn < pickTurn) {
          pickTurn = turn;
          pick = w;
        }
      }
      u = v;
      v = pick;
      if (u === u0 && v === v0) {
        return ring;
      }
    }
    return null;
  };
  for (const h of hits) {
    for (const [u, v] of [
      [h.u, h.v],
      [h.v, h.u],
    ]) {
      const ring = walk(u, v);
      if (ring && area2(ring) > 0 && insideRing(p, ring)) {
        return ring;
      }
    }
  }
  return null;
}

/** How far `p` is from the nearest side of a ring. */
function edgeDistance(p: Point, ring: Point[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

/** Grid steps across a shape when looking for room for its label. */
const SPOT_GRID = 16;

/**
 * Where a shape's label may go, best first: its middle by area if that's inside and not much
 * nearer a side than the roomiest point, then points inside on a grid, furthest from the sides
 * first (so a concave room's label stays in the room).
 */
export function labelPoints(shape: AreaShape): Point[] {
  if (shape.circle) {
    return [shape.circle.c];
  }
  const ring = shape.corners;
  const xs = ring.map(q => q.x);
  const ys = ring.map(q => q.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const grid: {p: Point; d: number}[] = [];
  for (let i = 1; i < SPOT_GRID; i++) {
    for (let j = 1; j < SPOT_GRID; j++) {
      const q = {x: Math.round(x0 + ((x1 - x0) * i) / SPOT_GRID), y: Math.round(y0 + ((y1 - y0) * j) / SPOT_GRID)};
      if (insideRing(q, ring)) {
        grid.push({p: q, d: edgeDistance(q, ring)});
      }
    }
  }
  grid.sort((a, b) => b.d - a.d);
  const c = {x: Math.round(shape.centre.x), y: Math.round(shape.centre.y)};
  const roomiest = grid.length ? grid[0].d : 0;
  const middle = insideRing(c, ring) && edgeDistance(c, ring) >= roomiest / 2 ? [c] : [];
  return [...middle, ...grid.map(g => g.p)];
}

/**
 * The closed shape round `p`: the face of the lines it falls in, or a circle round it, whichever is
 * smaller; null if neither.
 */
export function shapeAt(segs: AreaSeg[], circles: AreaCircle[], p: Point): AreaShape | null {
  const ring = faceAt(segs, p);
  const face: AreaShape | null = ring ? {corners: ring, px2: Math.abs(area2(ring)) / 2, centre: centroid(ring)} : null;
  let round: AreaShape | null = null;
  for (const c of circles) {
    const px2 = Math.PI * c.r * c.r;
    if (Math.hypot(p.x - c.c.x, p.y - c.c.y) < c.r && (!round || px2 < round.px2)) {
      round = {corners: [], px2, centre: c.c, circle: c};
    }
  }
  if (face && round) {
    return round.px2 < face.px2 ? round : face;
  }
  return face || round;
}

/** A side within this many px of flat or upright counts as flat or upright (DraftView ALIGNED_PX). */
const ALIGNED_PX = 2;
/** Read-back error of a page line's ends, px, plus this much of its length (DraftView READBACK_PX, STRETCH). */
const READBACK_PX = 1.2;
const STRETCH = 0.0015;

/**
 * A regular polygon's exact area, n·s² / (4·tan(π/n)), for its side tidied to whole steps as a
 * label is; null if the ring isn't one: 3 to 12 sides (corners on a straight run dropped) within
 * max(2 px, 1.5%) of each other, turning the same way by 360°/n ± 3° at each corner. Its whole-pixel
 * corners would give an 8 mm hexagon 167 mm², not its 166.3.
 */
function regularArea(ring: Point[], stepPx: number): number | null {
  const turn = (a: Point, b: Point, c: Point) => {
    let t = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
    while (t > Math.PI) {
      t -= 2 * Math.PI;
    }
    while (t <= -Math.PI) {
      t += 2 * Math.PI;
    }
    return t;
  };
  const pts = ring.filter((b, i) => {
    const a = ring[(i - 1 + ring.length) % ring.length];
    const c = ring[(i + 1) % ring.length];
    return Math.abs(turn(a, b, c)) > Math.PI / 180;
  });
  const n = pts.length;
  if (n < 3 || n > 12) {
    return null;
  }
  const sides = pts.map((a, i) => Math.hypot(pts[(i + 1) % n].x - a.x, pts[(i + 1) % n].y - a.y));
  const mean = sides.reduce((t, v) => t + v, 0) / n;
  if (sides.some(v => Math.abs(v - mean) > Math.max(2, 0.015 * mean))) {
    return null;
  }
  const want = (2 * Math.PI) / n;
  const turns = pts.map((b, i) => turn(pts[(i - 1 + n) % n], b, pts[(i + 1) % n]));
  const sign = Math.sign(turns[0]);
  if (turns.some(t => Math.sign(t) !== sign || Math.abs(Math.abs(t) - want) > (3 * Math.PI) / 180)) {
    return null;
  }
  const k = Math.round(mean / stepPx);
  const side = k > 0 && Math.abs(mean - k * stepPx) <= Math.min(READBACK_PX + STRETCH * mean, 0.4 * stepPx) ? k * stepPx : mean;
  return (n * side * side) / (4 * Math.tan(Math.PI / n));
}

/**
 * The area `raw` of a ring with sloping sides, scaled as its overall width and height tidy: each
 * within read-back error of a whole number of `stepPx` is taken as that many steps. A rectangle with
 * a rounded or chamfered corner (Corner, 0.16.0) reads back a pixel or two wide as its sides do,
 * enough to hide what the corner took off; other shapes change by no more than that error.
 */
function boxArea(pts: Point[], raw: number, stepPx: number): number {
  const fit = (len: number) => {
    const k = Math.round(len / stepPx);
    const tol = Math.min(READBACK_PX + STRETCH * len, 0.4 * stepPx);
    return k > 0 && Math.abs(len - k * stepPx) <= tol ? (k * stepPx) / len : 1;
  };
  const xs = pts.map(q => q.x);
  const ys = pts.map(q => q.y);
  return raw * fit(Math.max(...xs) - Math.min(...xs)) * fit(Math.max(...ys) - Math.min(...ys));
}

/**
 * A ring's area in px², its sides tidied first if they are all flat or upright. The ring's corners
 * are whole pixels, so a 30 × 25.5 mm rectangle at 1:1 is 354 × 301 px and its corners give 764 mm²,
 * though its labels say 765. So, as the view tidies a flat or upright line's label (DraftView
 * tidyValue), a side within read-back error of a whole number of `stepPx` is taken as that many
 * steps. Lines sticking in (walked down and back) are dropped first, and a side split where a line
 * meets it is taken whole. A regular polygon (sloping sides) gets the exact area for its side,
 * tidied (regularArea). Any other ring with a sloping side gets the area its corners give, scaled as
 * its width and height tidy (boxArea); one whose tidied sides don't close keeps its corners' area.
 */
export function tidyArea(ring: Point[], stepPx: number): number {
  const raw = Math.abs(area2(ring)) / 2;
  if (!(stepPx > 0) || ring.length < 4) {
    return raw;
  }
  // Drop spikes: a corner walked to and straight back from.
  const pts = ring.slice();
  for (let changed = true; changed && pts.length > 2; ) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length > 2; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length];
      const next = pts[(i + 1) % pts.length];
      if (prev === next || (prev.x === next.x && prev.y === next.y)) {
        // Remove the spike's tip and the repeated point after it.
        const j = (i + 1) % pts.length;
        pts.splice(Math.max(i, j), 1);
        pts.splice(Math.min(i, j), 1);
        changed = true;
        break;
      }
    }
  }
  // Each side as a run along x (h) or y (v), signed; runs the same way in a row joined.
  type Run = {h: boolean; len: number};
  let runs: Run[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (Math.abs(dy) <= ALIGNED_PX && Math.abs(dx) > ALIGNED_PX) {
      runs.push({h: true, len: dx});
    } else if (Math.abs(dx) <= ALIGNED_PX && Math.abs(dy) > ALIGNED_PX) {
      runs.push({h: false, len: dy});
    } else if (Math.abs(dx) > ALIGNED_PX || Math.abs(dy) > ALIGNED_PX) {
      return regularArea(pts, stepPx) ?? boxArea(pts, raw, stepPx); // a sloping side
    }
  }
  for (let changed = true; changed && runs.length > 1; ) {
    changed = false;
    for (let i = 0; i < runs.length && runs.length > 1; i++) {
      const j = (i + 1) % runs.length;
      if (runs[i].h === runs[j].h && Math.sign(runs[i].len) === Math.sign(runs[j].len)) {
        runs[i] = {h: runs[i].h, len: runs[i].len + runs[j].len};
        runs.splice(j, 1);
        changed = true;
        break;
      }
    }
  }
  if (runs.length < 4) {
    return raw;
  }
  runs = runs.map(r => {
    const len = Math.abs(r.len);
    const k = Math.round(len / stepPx);
    const tol = Math.min(READBACK_PX + STRETCH * len, 0.4 * stepPx);
    return k > 0 && Math.abs(len - k * stepPx) <= tol ? {h: r.h, len: Math.sign(r.len) * k * stepPx} : r;
  });
  const out: Point[] = [];
  let x = 0;
  let y = 0;
  for (const r of runs) {
    out.push({x, y});
    if (r.h) {
      x += r.len;
    } else {
      y += r.len;
    }
  }
  if (Math.abs(x) > 1e-6 * stepPx || Math.abs(y) > 1e-6 * stepPx) {
    return raw; // the tidied sides don't meet
  }
  return Math.abs(area2(out)) / 2;
}

/**
 * An area's label, in units that suit its size: square metres to two places ("12.27 m²"), or below
 * 0.1 m² whole square millimetres ("765 mm²": at 1:1 a whole page is under 0.02 m²), to one place
 * below 10 and two below 1; square feet to one place ("132.5 sq ft"), or below 1 sq ft square inches
 * to one place ("18.5 sq in"), two below 1 ("0.04 sq in", not "0 sq in"). `px2` is in page px²,
 * drawn at 1:`scaleN` with `pxPerMm` page px to a mm.
 */
export function areaText(px2: number, metric: boolean, scaleN: number, pxPerMm: number): string {
  const mm2 = (px2 / (pxPerMm * pxPerMm)) * scaleN * scaleN;
  const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;
  if (metric) {
    return mm2 >= 1e5 ? `${round(mm2 / 1e6, 2)} m²` : `${round(mm2, mm2 < 1 ? 2 : mm2 < 10 ? 1 : 0)} mm²`;
  }
  const in2 = mm2 / (25.4 * 25.4);
  return in2 >= 144 ? `${round(in2 / 144, 1)} sq ft` : `${round(in2, in2 < 1 ? 2 : 1)} sq in`;
}

/** The units of an area label (areaText's): metric for m² and mm², else imperial. Null if it isn't one. */
export function areaKind(text: string | null | undefined): 'metric' | 'imperial' | null {
  const m = /^\d+(?:\.\d+)? (m²|mm²|sq ft|sq in)$/.exec((text || '').trim());
  return m ? (m[1].endsWith('²') ? 'metric' : 'imperial') : null;
}
