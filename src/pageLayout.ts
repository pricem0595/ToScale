/**
 * The Nomad note screen, and the page's scale note. Pure, so Jest tests it.
 *
 * Layout from the note's own pen-free areas (logcat `HandWriteClient rectList`, 2026-12-02): the
 * toolbar covers x ≥ 1305; the title and page-number bar covers y 1773–1872, with the title at
 * x 110–328 and the page arrows at x 969–1294. The bar is drawn over the page, and its middle
 * shows page content.
 *
 * A page's scale (Matt, 2026-12-02) is a small text box in that bar, "SCALE 1:48", so it travels
 * with the page through reordering, renames and copies. It sits right-aligned just before the
 * page arrows, clear of long note titles. From 0.6.5 to 0.6.8 a changed page's note also said the
 * scale it started at, "SCALE 1:20 (orig 1:10)", in a box reaching left to x 480; with scales
 * offered by what the page can take, Matt dropped it (2026-12-02). Those notes are still read, and
 * rewritten plain at the next rescale.
 */
import {scaleText, validScale} from './settings';
import template from './template.json';

export type Rect = {left: number; top: number; right: number; bottom: number};

export const TOOLBAR_LEFT = 1305;
export const BAR_TOP = 1773;
export const SCALE_NOTE_RECT: Rect = {left: 700, top: 1802, right: 955, bottom: 1844};
export const SCALE_NOTE_FONT = 30;

/**
 * The origin of ToScale's page template (tools/make_template.py, from template.json): an X and a Y
 * axis ticked every 1 in on paper, so at 1:N a tick is N inches (25.4·N mm on X). A rescale keeps
 * this point fixed (Matt, 2026-12-02, in place of the drawing's top-left corner), so everything
 * keeps its reading on the axes. Pages without the template rescale about it too.
 */
export const ORIGIN = {x: template.originX, y: template.originY};

const NUM = '(\\d+(?:\\.\\d+)?)';
const NOTE = new RegExp(`^SCALE 1:${NUM}(?: \\(orig 1:${NUM}\\))?$`);

/**
 * The note app clips right-aligned text a few pixels short of its end: a final ")" lost its outer
 * half (0.6.5), and the last digit of "SCALE 1:10" its right side (0.6.8 screenshot). A no-break
 * space at the end takes the clip instead; an ordinary trailing space wouldn't, as Android leaves
 * trailing spaces out when it right-aligns.
 */
const NOTE_END = '\u00A0';

/** "SCALE 1:10", ended with the no-break space. */
export function scaleNoteText(n: number): string {
  return `SCALE ${scaleText(n)}${NOTE_END}`;
}

/** The scale in a scale note's text, or null if it isn't one. An "(orig 1:N)" (0.6.5–0.6.8) is ignored. */
export function parseScaleNote(text: string | null | undefined): number | null {
  const m = NOTE.exec((text || '').trim());
  if (!m || (m[2] !== undefined && !validScale(Number(m[2])))) {
    return null;
  }
  const n = Number(m[1]);
  return validScale(n) ? n : null;
}

export type TextBoxInfo = {content: string | null | undefined; rect: Rect};

/** The page's scale note: the first text box in the bar that reads "SCALE 1:N". */
export function findScaleNote(texts: TextBoxInfo[]): {scaleN: number; rect: Rect} | null {
  for (const t of texts) {
    const n = parseScaleNote(t.content);
    if (n !== null && t.rect && t.rect.top >= BAR_TOP) {
      return {scaleN: n, rect: t.rect};
    }
  }
  return null;
}

/** The drawing's box after resizing by `factor` about the template's origin. */
export function scaledRect(r: Rect, factor: number): Rect {
  return scaledAbout(r, ORIGIN.x, ORIGIN.y, factor);
}

/** A box scaled by `factor` about the point (ox, oy): where a drawing's contents end up. */
export function scaledAbout(r: Rect, ox: number, oy: number, factor: number): Rect {
  return {
    left: Math.round(ox + (r.left - ox) * factor),
    top: Math.round(oy + (r.top - oy) * factor),
    right: Math.round(ox + (r.right - ox) * factor),
    bottom: Math.round(oy + (r.bottom - oy) * factor),
  };
}

/**
 * Whether two boxes match, within rounding: 3 px plus 1% of the expected size, plus `factor` px
 * for a box that was resized by that factor. The page reports whole pixels, so the half-pixel it
 * rounded away before a resize comes back multiplied: a tiny drawing grown ×4.8 landed 4 px from
 * its whole-pixel prediction (0.6.5), and was wrongly called unconfirmed.
 */
export function nearRect(a: Rect, b: Rect, factor = 0): boolean {
  const tx = 3 + factor + 0.01 * Math.abs(b.right - b.left);
  const ty = 3 + factor + 0.01 * Math.abs(b.bottom - b.top);
  return (
    Math.abs(a.left - b.left) <= tx &&
    Math.abs(a.right - b.right) <= tx &&
    Math.abs(a.top - b.top) <= ty &&
    Math.abs(a.bottom - b.bottom) <= ty
  );
}

/** Whether a box fits the drawing area: on the page, left of the toolbar, above the bar. */
export function fitsDrawingArea(r: Rect): boolean {
  return r.left >= 0 && r.top >= 0 && r.right <= TOOLBAR_LEFT && r.bottom <= BAR_TOP;
}

/**
 * Whether the drawing (`ink`: its lines' and strokes' extent) still fits the drawing area once
 * resized by `factor` about the origin, allowing for line widths, which scale too. Judged by the
 * ink and not the lasso box: that box is at least 180 px square and centred, so round a small
 * drawing near the origin it reaches past the origin, and would run off the page when grown
 * though the lines fit.
 */
export function contentFits(ink: Rect, factor: number): boolean {
  const r = scaledAbout(ink, ORIGIN.x, ORIGIN.y, factor);
  const pad = Math.max(6, 3 * factor);
  return fitsDrawingArea({left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad});
}
