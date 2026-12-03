/**
 * ToScale length maths. Pure functions with no React Native or SDK imports, so Jest tests them
 * directly (__tests__/geometry.test.ts). Facts behind the constants: PLAN.md, Phase 0 results.
 */

/**
 * Units (Matt, 2026-12-01): feet and inches, or millimetres. Imperial values are carried in
 * inches throughout; feet only exist in what is typed and shown.
 */
export type Unit = 'ftin' | 'mm';
export type Point = {x: number; y: number};

/** The Nomad screen is 1404 px across 118.872 mm (300 ppi); ruler-checked within 0.5% (P6). */
export const NOMAD_SCREEN_WIDTH_MM = 118.872;
export const MM_PER_IN = 25.4;
/** Shortest line ToScale will draw, in page pixels. */
export const MIN_LINE_PX = 2;

/** Page pixels per millimetre on screen. A page is shown full-width, whatever its pixel width. */
export function pxPerMm(pageWidthPx: number): number {
  return pageWidthPx / NOMAD_SCREEN_WIDTH_MM;
}

export type ParseResult =
  | {ok: true; value: number}
  | {ok: false; reason: 'empty' | 'invalid' | 'zero'};

/** `value` is inches for 'ftin', millimetres for 'mm'. */
export function toMm(value: number, unit: Unit): number {
  return unit === 'ftin' ? value * MM_PER_IN : value;
}

/** Returns inches for 'ftin', millimetres for 'mm'. */
export function fromMm(mm: number, unit: Unit): number {
  return unit === 'ftin' ? mm / MM_PER_IN : mm;
}

/** Page pixels to draw for a real-world length at scale 1:N. */
export function lengthToPx(value: number, unit: Unit, scaleN: number, pxPerMmValue: number): number {
  return (toMm(value, unit) / scaleN) * pxPerMmValue;
}

/** Real-world length, in `unit`, that a drawn length in page pixels stands for at scale 1:N. */
export function pxToLength(px: number, unit: Unit, scaleN: number, pxPerMmValue: number): number {
  return fromMm((px / pxPerMmValue) * scaleN, unit);
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Round half away from zero, so opposite directions round alike and 45° lines stay at 45°. */
function roundOffset(v: number): number {
  return Math.sign(v) * Math.round(Math.abs(v));
}

/**
 * The new end point for a line that keeps its start and direction and gets a new length.
 * The offset from the start is rounded to whole pixels, as the Nomad stores points. The start
 * is never changed. Returns null for a zero-length line (no direction) or a length below 1 px.
 */
export function resizeLine(start: Point, end: Point, lengthPx: number): Point | null {
  const d = distance(start, end);
  if (d === 0 || !(lengthPx >= 1)) {
    return null;
  }
  const k = lengthPx / d;
  return {
    x: start.x + roundOffset((end.x - start.x) * k),
    y: start.y + roundOffset((end.y - start.y) * k),
  };
}

export function insidePage(p: Point, pageWidth: number, pageHeight: number): boolean {
  return p.x >= 0 && p.y >= 0 && p.x < pageWidth && p.y < pageHeight;
}

/**
 * A length for display, with its unit: "8 ft 2 in", "10 ft", "6.5 in", "63.5 mm". Inches and mm
 * are shown to 0.1, trailing zeros dropped. Imperial rounds first, so 119.97 in reads "10 ft",
 * not "9 ft 12 in".
 */
export function formatLength(value: number, unit: Unit): string {
  if (unit === 'mm') {
    return `${Number(value.toFixed(1))} mm`;
  }
  const tenths = Math.round(value * 10);
  const ft = Math.floor(tenths / 120);
  const inches = (tenths - ft * 120) / 10;
  if (ft === 0) {
    return `${inches} in`;
  }
  return inches === 0 ? `${ft} ft` : `${ft} ft ${inches} in`;
}

export type CardSide = 'top' | 'bottom';

/**
 * Where the prompt card goes (Matt, 2026-12-01): never over the line just drawn. The card takes
 * the taller clear band, above or below the line's screen extent. So a line in the top half puts
 * the card at the bottom, and the reverse; for a line spanning both halves, the roomier side.
 */
export function cardSide(lineTopY: number, lineBottomY: number, screenHeight: number): CardSide {
  const above = Math.min(lineTopY, lineBottomY);
  const below = screenHeight - Math.max(lineTopY, lineBottomY);
  return below >= above ? 'bottom' : 'top';
}
