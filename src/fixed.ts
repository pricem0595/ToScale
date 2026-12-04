/**
 * Fixed lines (Matt, 2026-12-04). Lasso a line and tap Set fixed: ToScale writes a small anchor
 * beside it. A line whose end lies on a fixed line can then have its length set: that end stays put
 * and the other end moves, away from the fixed line. A plugin can't attach data to a line, so the
 * anchor on the page is the record: the anchor belongs to the line nearest it, moves with it if
 * both are lassoed and moved, and deleting the anchor (or Unfix) frees the line.
 *
 * Pure functions only; flow.ts reads the page and writes the anchor.
 */
import type {Point} from './geometry';
import type {Rect} from './pageLayout';
import {LOOSE_NEAR, Seg, rectSegDistance} from './drawing';

/** The anchor's text: one character, in a text box beside the line, like a label. */
export const ANCHOR = '⚓';

/**
 * How near a line's end must be to a fixed line to count as on it, in page px (0.85 mm). Draft and
 * the note's own line tool put ends exactly on a line (to the nearest px); ends placed by eye with a
 * fineliner (8 px of ink) look joined from about this close.
 */
export const TOUCH_PX = 10;

export const isAnchor = (text: string | null | undefined): boolean => (text || '').trim() === ANCHOR;

/** Distance from a point to a segment. */
export function pointSegDistance(p: Point, s: Seg): number {
  const dx = s.end.x - s.start.x;
  const dy = s.end.y - s.start.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - s.start.x) * dx + (p.y - s.start.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (s.start.x + t * dx), p.y - (s.start.y + t * dy));
}

/**
 * Each text's line, for the page's anchors: the index of the straight line nearest it, if within
 * LOOSE_NEAR px (where a label moved by hand still counts as its line's). -1 for other text and for
 * an anchor with no line near it.
 */
export function anchorLines(texts: {text: string; rect: Rect}[], lines: Seg[]): number[] {
  return texts.map(t => {
    if (!isAnchor(t.text)) {
      return -1;
    }
    let best = -1;
    let near = LOOSE_NEAR;
    lines.forEach((l, i) => {
      const d = rectSegDistance(t.rect, l);
      if (d <= near) {
        best = i;
        near = d;
      }
    });
    return best;
  });
}

/** The indices of the page's fixed lines. */
export function fixedLines(texts: {text: string; rect: Rect}[], lines: Seg[]): Set<number> {
  return new Set(anchorLines(texts, lines).filter(i => i >= 0));
}

/** Which ends of line `i` lie on a fixed line other than itself. */
export function heldEnds(i: number, lines: Seg[], fixed: Set<number>, tol = TOUCH_PX): {start: boolean; end: boolean} {
  const line = lines[i];
  const on = (p: Point) => [...fixed].some(f => f !== i && pointSegDistance(p, lines[f]) <= tol);
  return {start: on(line.start), end: on(line.end)};
}

/**
 * What Set length does with line `i`: keep its start or its end (the one on a fixed line), or why it
 * can't: the line is fixed itself, touches no fixed line, or is held at both ends.
 */
export type LengthPlan = {keep: 'start' | 'end'} | {refused: 'fixed' | 'free' | 'both'};

export function lengthPlan(i: number, lines: Seg[], fixed: Set<number>): LengthPlan {
  if (fixed.has(i)) {
    return {refused: 'fixed'};
  }
  const held = heldEnds(i, lines, fixed);
  if (held.start && held.end) {
    return {refused: 'both'};
  }
  if (held.start) {
    return {keep: 'start'};
  }
  if (held.end) {
    return {keep: 'end'};
  }
  return {refused: 'free'};
}

/**
 * Which of ToScale's lasso buttons to show for a lasso holding line `i` alone (Matt: "Set length"
 * only on a line touching a fixed line, "Set fixed" in its place otherwise). A line touching a fixed
 * line offers both, so a chain of walls can be fixed one after another. A fixed line offers Unfix.
 */
export function lassoButtons(i: number, lines: Seg[], fixed: Set<number>): {setLength: boolean; setFixed: boolean; unfix: boolean} {
  if (fixed.has(i)) {
    return {setLength: false, setFixed: false, unfix: true};
  }
  const held = heldEnds(i, lines, fixed);
  return {setLength: held.start || held.end, setFixed: true, unfix: false};
}
