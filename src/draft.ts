/**
 * Draft mode's pure parts: the length step, the snap ends, and the line it writes. No React
 * Native or SDK imports. The drawing itself is native (android/.../draft/DraftView.kt).
 */
import {Point, Unit, lengthToPx} from './geometry';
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
