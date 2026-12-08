/**
 * Draft mode's pure parts: the length step, the snap ends, and the line it writes. No React
 * Native or SDK imports. The drawing itself is native (android/.../draft/DraftView.kt).
 */
import {Point, Unit, distance, lengthToPx} from './geometry';
import {PX_PER_PEN_WIDTH} from './drawing';
import type {Seg} from './drawing';

/** Length steps a drafted line snaps to, smallest first: inches for ft + in, mm for mm. */
export const STEPS_IN = [0.25, 0.5, 1, 2, 3, 6, 12];
export const STEPS_MM = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

/** The smallest step a pen can pick out: 4 px is about 0.34 mm on the Nomad's screen. */
export const MIN_STEP_PX = 4;

/** The finest step that is at least MIN_STEP_PX at this scale; the largest if none is. */
export function draftStep(unit: Unit, scaleN: number, pxPerMmValue: number): number {
  const steps = unit === 'mm' ? STEPS_MM : STEPS_IN;
  return steps.find(s => lengthToPx(s, unit, scaleN, pxPerMmValue) >= MIN_STEP_PX) ?? steps[steps.length - 1];
}

/** A step for the bar: "¼ in", "1 in", "1 ft", "20 mm". */
export function stepText(step: number, unit: Unit): string {
  if (unit === 'mm') {
    return `${step} mm`;
  }
  if (step === 12) {
    return '1 ft';
  }
  return `${step === 0.25 ? '¼' : step === 0.5 ? '½' : step} in`;
}

/**
 * The page's straight lines as x0, y0, x1, y1 in turn, for DraftView to snap to: their ends, and
 * anywhere along them.
 */
export function segsOf(lines: Seg[]): number[] {
  return lines.flatMap(l => [l.start.x, l.start.y, l.end.x, l.end.y]);
}

export type Pen = {type: number; width: number; color: number};

/** Pen types a line can be drawn in: ink pen, needle point (fineliner), marker, calligraphy. */
const LINE_PENS = [1, 10, 11, 14];
export const FALLBACK_PEN: Pen = {type: 10, width: 400, color: 0};

/** The note's selected pen from getPenInfo's result, or the fallback if it isn't a drawing pen. */
export function notePen(info: unknown): Pen {
  const p = info as Partial<Pen> | null;
  if (!p || typeof p !== 'object') {
    return FALLBACK_PEN;
  }
  const {type, width, color} = p;
  if (typeof type !== 'number' || !LINE_PENS.includes(type) || typeof width !== 'number' || !(width > 0) || typeof color !== 'number') {
    return FALLBACK_PEN;
  }
  return {type, width, color};
}

/**
 * The circle insertGeometry (or a sticker) gets for a drafted circle round `c`, `r` px across to
 * its edge, in `pen`: GEO_circle, an ellipse with both radii `r` (the SDK's Geometry docs).
 */
export function circleGeometry(c: Point, r: number, pen: Pen) {
  return {
    type: 'GEO_circle',
    points: [],
    penColor: pen.color,
    penType: pen.type,
    penWidth: pen.width,
    ellipseCenterPoint: {x: c.x, y: c.y},
    ellipseMajorAxisRadius: r,
    ellipseMinorAxisRadius: r,
    ellipseAngle: 0,
  };
}

/**
 * The straight line insertGeometry gets for a drafted line from `a` to `b`, in `pen`. The Nomad
 * stores inserted points stretched by about 0.1% from the top-left (900 px becomes 901), with the
 * view open or closed; every point alike, so corners still meet (measured on the Nomad, 0.9.0).
 */
export function draftGeometry(a: Point, b: Point, pen: Pen) {
  return {
    type: 'straightLine',
    points: [
      {x: a.x, y: a.y},
      {x: b.x, y: b.y},
    ],
    penColor: pen.color,
    penType: pen.type,
    penWidth: pen.width,
    ellipseCenterPoint: null,
    ellipseMajorAxisRadius: 0,
    ellipseMinorAxisRadius: 0,
    ellipseAngle: 0,
  };
}

// ---------- Dashed lines (0.11.0) ----------

/**
 * Draft's toolbar tools, as DraftView.kt's TOOL_NAMES: solid lines, dashed ones (overhangs),
 * rectangles, regular polygons, circles, doors (entryways), Offset, Trim, Dim, Measure, Area,
 * Select (0.14.0) and Corner (0.16.0).
 */
export const DRAFT_TOOLS = ['line', 'dashed', 'rect', 'polygon', 'circle', 'door', 'offset', 'trim', 'dim', 'measure', 'area', 'select', 'corner'] as const;
export type DraftTool = (typeof DRAFT_TOOLS)[number];

/** The tool named in DraftView's tool event, Line if it's none of them. */
export function toolNamed(name: unknown): DraftTool {
  return (DRAFT_TOOLS as readonly unknown[]).includes(name) ? (name as DraftTool) : 'line';
}

/**
 * A door's arc dots are lines up to this long: DraftView.kt's arcDots draws each a pixel along the
 * arc (up to 1.4 px), and the note reads points back to the nearest pixel, which made one 2.2 px on
 * the Nomad. Dashes are 8 px or more. Nothing to snap to.
 */
export const DOT_MAX_PX = 3.5;

function isDot(l: Seg): boolean {
  return distance(l.start, l.end) <= DOT_MAX_PX;
}

/** The page's lines without door arcs' dots. */
export function dropDots(lines: Seg[]): Seg[] {
  return lines.filter(l => !isDot(l));
}

/** How far off its circle a door's arc dot may read back, in px. */
const ARC_SLACK_PX = 3;

/** A door's first arc dot sits about a dot step (9 px) round the arc from the leaf's free end. */
const FIRST_DOT_PX = 15;

/** A door's arc swings 45° to its wall, whichever way the door opens (DraftView.kt's aimDoor). */
const DOOR_RAD = Math.PI / 4;

/**
 * Where the page's doors shut: for each line (a leaf) with arc dots round one of its ends (the
 * hinge), running dot to dot from its other end and swinging 45° to one side, the last dot's point.
 * DraftView.kt's arcDots puts that dot on the closed point, so a wall can go on from there.
 */
export function doorEnds(lines: Seg[]): Point[] {
  return doors(lines).map(d => d.shut);
}

/** The page's doors, as doorEnds finds them: each one's leaf (one of `lines`) and where it shuts. */
export function doors(lines: Seg[]): {leaf: Seg; shut: Point}[] {
  const dots = lines.filter(isDot).map(l => l.start);
  const out: {leaf: Seg; shut: Point}[] = [];
  for (const l of lines) {
    if (isDot(l)) {
      continue;
    }
    for (const [h, e] of [[l.start, l.end], [l.end, l.start]]) {
      const r = distance(h, e);
      const a0 = Math.atan2(e.y - h.y, e.x - h.x);
      // How far round the last dot may read back from 45°: a pixel or two, as an angle.
      const tol = Math.max(Math.PI / 36, 2 / r);
      // The dots on the circle round h through e, by angle from the leaf, per side.
      const sides: {p: Point; a: number}[][] = [[], []];
      for (const p of dots) {
        if (Math.abs(distance(p, h) - r) > ARC_SLACK_PX) {
          continue;
        }
        let a = Math.atan2(p.y - h.y, p.x - h.x) - a0;
        while (a > Math.PI) {
          a -= 2 * Math.PI;
        }
        while (a <= -Math.PI) {
          a += 2 * Math.PI;
        }
        // Further round than 45° too, so an arc that goes on past it isn't taken for a door.
        if (a !== 0 && Math.abs(a) <= 2 * DOOR_RAD) {
          sides[a > 0 ? 0 : 1].push({p, a: Math.abs(a)});
        }
      }
      for (const arc of sides) {
        arc.sort((m, n) => m.a - n.a);
        // From the leaf's free end, dot to dot round the arc: where the dots stop, the door shuts.
        let at = 0;
        let last: {p: Point; a: number} | null = null;
        for (const d of arc) {
          if ((d.a - at) * r > FIRST_DOT_PX) {
            break;
          }
          last = d;
          at = d.a;
        }
        const end = last;
        if (end && Math.abs(end.a - DOOR_RAD) <= tol) {
          out.push({leaf: l, shut: end.p});
        }
      }
    }
  }
  return out;
}

/**
 * A dashed line keeps the look of the line that follows the pen: DASH_PX dashes and DASH_GAP_PX
 * gaps as seen, DASH_INK_PX wide, the numbers DraftView.kt draws with. The note has no dashed line
 * style (insertGeometry takes a pen's colour, type and width only), so each dash is its own
 * straight line: DraftView lays them out, flow.ts writes them, joinDashes joins them back up.
 */
export const DASH_PX = 12;
export const DASH_GAP_PX = 8;
export const DASH_INK_PX = 3;

/** The pen a dashed line is written in: the note's pen at DASH_INK_PX wide. */
export function dashPen(pen: Pen): Pen {
  return {...pen, width: Math.round(DASH_INK_PX / PX_PER_PEN_WIDTH)};
}

/** A door's leaf: the line pen at half its width. */
export function leafPen(pen: Pen): Pen {
  return {...pen, width: Math.max(1, Math.round(pen.width / 2))};
}

/**
 * A dashed line from `a` to `b` as its dashes, as DraftView.kt's dashLayout lays them out (the same
 * steps and rounding, so Dim's dashed lines look like drawn ones): it starts and ends on a dash, the
 * gaps stay DASH_GAP_PX and the dashes fit a whole number of them, at least two; the round ends
 * add half the ink width at each end, so each dash is that much shorter than it looks.
 */
export function dashLayout(a: Point, b: Point): Seg[] {
  const len = distance(a, b);
  const ux = (b.x - a.x) / len;
  const uy = (b.y - a.y) / len;
  const n = Math.max(2, Math.round((len + DASH_GAP_PX) / (DASH_PX + DASH_GAP_PX)));
  const gap = Math.min(DASH_GAP_PX, len / 3);
  const seen = (len - (n - 1) * gap) / n;
  const inset = Math.min(DASH_INK_PX / 2, Math.max(0, (seen - 1) / 2));
  const out: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const s0 = i * (seen + gap) + inset;
    const e0 = i * (seen + gap) + seen - inset;
    const start = {x: Math.round(a.x + ux * s0), y: Math.round(a.y + uy * s0)};
    const end = {x: Math.round(a.x + ux * e0), y: Math.round(a.y + uy * e0)};
    if (start.x === end.x && start.y === end.y) {
      // Too short to round to two points: a pixel along the line's main direction.
      if (Math.abs(ux) >= Math.abs(uy)) {
        end.x += Math.sign(ux);
      } else {
        end.y += Math.sign(uy);
      }
    }
    out.push({start, end});
  }
  return out;
}

/** A door's arc has a dot about every this many px along it (DraftView.kt's DOT_STEP_PX). */
const DOT_STEP_PX = 9;

/**
 * A door's arc as DraftView.kt's arcDots draws it: centred on the hinge `h`, from the leaf's free
 * end `e` to where the door shuts (`shut`), the short way round, as dots a pixel long in whole px.
 * The free end gets none; the shut end gets the last, starting exactly there.
 */
export function arcDots(h: Point, e: Point, shut: Point): Seg[] {
  const r = distance(h, e);
  const a0 = Math.atan2(e.y - h.y, e.x - h.x);
  let sweep = Math.atan2(shut.y - h.y, shut.x - h.x) - a0;
  while (sweep > Math.PI) {
    sweep -= 2 * Math.PI;
  }
  while (sweep < -Math.PI) {
    sweep += 2 * Math.PI;
  }
  const n = Math.max(2, Math.round((Math.abs(sweep) * r) / DOT_STEP_PX));
  const turn = sweep < 0 ? -1 : 1;
  const out: Seg[] = [];
  for (let i = 1; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    const x = i === n ? shut.x : Math.round(h.x + r * Math.cos(a));
    const y = i === n ? shut.y : Math.round(h.y + r * Math.sin(a));
    out.push({start: {x, y}, end: {x: x + Math.round(-Math.sin(a) * turn), y: y + Math.round(Math.cos(a) * turn)}});
  }
  return out;
}

/** DraftView's dashes, x0 y0 x1 y1 in turn, as lines; [] if they aren't whole quadruples of numbers. */
export function dashSegs(raw: unknown): Seg[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length % 4 !== 0) {
    return [];
  }
  const n = raw.map(v => (typeof v === 'number' ? v : NaN));
  if (!n.every(Number.isFinite)) {
    return [];
  }
  const out: Seg[] = [];
  for (let i = 0; i < n.length; i += 4) {
    out.push({start: {x: n[i], y: n[i + 1]}, end: {x: n[i + 2], y: n[i + 3]}});
  }
  return out;
}

/** A dash read back is at most this long: DASH_PX, with slack for a short line's longer dashes. */
const DASH_MAX_PX = DASH_PX * 1.5;
/** The ink gap between dashes read back: DASH_GAP_PX, up to the round ends' width more, with slack. */
const GAP_MIN_PX = DASH_GAP_PX - 3;
const GAP_MAX_PX = DASH_GAP_PX + DASH_INK_PX + 3;
/**
 * How far a dash's ends may sit sideways of the line through the dashes before it: each end is
 * rounded to a whole px, so a lone 9 px dash points up to about 6° off its line.
 */
const DASH_SIDEWAYS_PX = 3;
/**
 * How far a dashed line's ends sit past its first and last dashes' ends: the note draws a line's
 * ends round, half its width past each end (DraftView.kt's DASH_ROUND_ENDS).
 */
const DASH_END_PX = DASH_INK_PX / 2;

/** How far p sits sideways of the line through a and b (a !== b). */
function sideways(p: Point, a: Point, b: Point): number {
  return Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / distance(a, b);
}

/**
 * The page's lines with each dashed line's dashes joined back into one line, so Draft snaps onto a
 * dashed line's ends and anywhere along it rather than onto every dash. Two or more short lines
 * (up to DASH_MAX_PX) in a row, each a dash gap after the last and in line with it, are a dashed
 * line, reaching DASH_END_PX past its end dashes. Other lines are kept as they are.
 */
export function joinDashes(lines: Seg[]): Seg[] {
  const short = lines.map(l => {
    const len = distance(l.start, l.end);
    return len > 0 && len <= DASH_MAX_PX;
  });
  const used = lines.map(() => false);
  const out: Seg[] = lines.filter((_, i) => !short[i]);
  // The next dash after `end`, going away from `from`: its near end a gap past `end`, its far end
  // further on, both in line. Returns the dash's index and its far end.
  const next = (from: Point, end: Point): {i: number; far: Point} | null => {
    const len = distance(from, end);
    const ux = (end.x - from.x) / len;
    const uy = (end.y - from.y) / len;
    for (let i = 0; i < lines.length; i++) {
      if (!short[i] || used[i]) {
        continue;
      }
      for (const [near, far] of [
        [lines[i].start, lines[i].end],
        [lines[i].end, lines[i].start],
      ]) {
        const gap = (near.x - end.x) * ux + (near.y - end.y) * uy;
        const on = (far.x - near.x) * ux + (far.y - near.y) * uy;
        if (
          gap >= GAP_MIN_PX &&
          gap <= GAP_MAX_PX &&
          on > 0 &&
          sideways(near, from, end) <= DASH_SIDEWAYS_PX &&
          sideways(far, from, end) <= DASH_SIDEWAYS_PX
        ) {
          return {i, far};
        }
      }
    }
    return null;
  };
  for (let i = 0; i < lines.length; i++) {
    if (!short[i] || used[i]) {
      continue;
    }
    used[i] = true;
    let start = lines[i].start;
    let end = lines[i].end;
    let dashes = 1;
    for (let n = next(start, end); n; n = next(start, end)) {
      used[n.i] = true;
      end = n.far;
      dashes++;
    }
    for (let n = next(end, start); n; n = next(end, start)) {
      used[n.i] = true;
      start = n.far;
      dashes++;
    }
    if (dashes > 1) {
      const len = distance(start, end);
      const ux = (end.x - start.x) / len;
      const uy = (end.y - start.y) / len;
      out.push({
        start: {x: Math.round(start.x - ux * DASH_END_PX), y: Math.round(start.y - uy * DASH_END_PX)},
        end: {x: Math.round(end.x + ux * DASH_END_PX), y: Math.round(end.y + uy * DASH_END_PX)},
      });
    } else {
      out.push(lines[i]);
    }
  }
  return out;
}
