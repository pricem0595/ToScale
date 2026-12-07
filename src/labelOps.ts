/**
 * Dimension labels and other text on the Nomad: writing a line's label when its length is set,
 * rewriting a page's labels for Convert, and reading the page's drawing.
 *
 * Every label change is an editor edit, so Undo keeps working: insertText for a new label, and
 * modifyLassoText on a lasso holding only that label to change one. **No page-data writes on text
 * boxes**: in 0.6.0, labels rewritten with modifyPageElements crashed the note app the next time
 * its native code processed them (a heap error inside the lasso resize, then "stoi: no
 * conversion"), on 2026-12-02.
 */
import {PluginCommAPI, PluginFileAPI, PluginNoteAPI} from 'sn-plugin-lib';
import {errorText, log} from './log';
import {ExactLabel, LABEL_FONT, LabelBox, LabelKind, convertExact, parseLabel} from './labels';
import type {Point} from './geometry';
import type {PageLine} from './lineOps';
import {isStraightLine} from './lineOps';
import {BAR_TOP, Rect, parseScaleNote} from './pageLayout';
import {Drawing, PageText, Seg, LIFT_INSET, clearOf, findSeg, inkPx, labelBoxFor, liftBox, matchLabels, spotFor} from './drawing';

const ok = (r: any) => (r && r.success ? r.result : undefined);

function recycleAll(list: any[]) {
  for (const el of list) {
    if (el && el.uuid) {
      PluginCommAPI.recycleElement(el.uuid);
    }
  }
}

async function clearLasso() {
  try {
    await PluginCommAPI.setLassoBoxState(2);
  } catch (e) {
    log('lasso.clear.throw', errorText(e));
  }
}

export type PageLabel = {num: number; text: string; rect: Rect};

/** The page's scale, from its "SCALE 1:N" note in the bottom bar. */
function noteScale(all: any[]): number | null {
  for (const el of all) {
    const tb = el && el.type === 500 ? el.textBox : null;
    if (tb && tb.textRect && tb.textRect.top >= BAR_TOP) {
      const n = parseScaleNote(tb.textContentFull);
      if (n !== null) {
        return n;
      }
    }
  }
  return null;
}

/** The page's straight lines, as drawn. */
function straightLines(all: any[]): Seg[] {
  const out: Seg[] = [];
  for (const el of all) {
    const pts = el && el.type === 700 && el.geometry && Array.isArray(el.geometry.points) ? el.geometry.points : [];
    if (pts.length >= 2 && isStraightLine(el)) {
      out.push({start: {x: pts[0].x, y: pts[0].y}, end: {x: pts[1].x, y: pts[1].y}});
    }
  }
  return out;
}

/** The line's label, if the page has one: where ToScale puts it, or moved by hand (rescale.matchLabels). */
export async function findLineLabel(line: PageLine): Promise<PageLabel | null> {
  const all: any[] = ok(await PluginFileAPI.getElements(line.page, line.path)) || [];
  let found: PageLabel | null = null;
  try {
    const lines = straightLines(all);
    let at = findSeg({start: line.start, end: line.end}, lines, 3);
    if (at < 0) {
      lines.push({start: line.start, end: line.end});
      at = lines.length - 1;
    }
    const labels: {num: number; text: string; rect: Rect; tb: any}[] = [];
    for (const el of all) {
      const tb = el && el.type === 500 ? el.textBox : null;
      const text: string = (tb && tb.textContentFull) || '';
      if (tb && tb.textRect && tb.textRect.top < BAR_TOP && parseLabel(text)) {
        labels.push({num: el.numInPage, text, rect: {...tb.textRect}, tb});
      }
    }
    const matched = matchLabels(labels, lines, noteScale(all), line.pageWidth);
    const k = matched.findIndex(l => l === lines[at]);
    if (k >= 0) {
      const {num, text, rect, tb} = labels[k];
      found = {num, text, rect};
      log('label.find', {line: line.num, label: found, font: tb.fontSize, align: tb.textAlign});
    }
  } finally {
    recycleAll(all);
  }
  if (!found) {
    log('label.find', {line: line.num, label: null});
  }
  return found;
}

function labelPayload(text: string, box: LabelBox) {
  return {
    textContentFull: text,
    textRect: box.rect,
    fontSize: LABEL_FONT,
    textAlign: box.align,
    textBold: 0,
    textItalics: 0,
    textFrameWidthType: 0,
    textFrameStyle: 0,
    textEditable: 1,
  };
}

/** A new label. One Undo removes it. */
export async function insertLabel(text: string, box: LabelBox): Promise<boolean> {
  const res: any = await PluginNoteAPI.insertText(labelPayload(text, box));
  const done = !!ok(res);
  log('label.insert', {text, rect: box.rect, side: box.side, done, error: res && res.error});
  return done;
}

/**
 * Lasso just this text box: inside it, through the part no ink reaches when ink crosses it
 * (rescale.liftBox). True only if the lasso holds exactly one text box, with this text at this
 * box, checked before anything is changed (numbers can change as other elements are edited, so
 * they aren't used). Otherwise the lasso is ended and `what` logged with what was caught.
 */
async function lassoText(what: string, text: string, rect: Rect, marks: Seg[]): Promise<boolean> {
  const box = liftBox(rect, marks);
  if (!box) {
    log(what, {text, rect, part: null, done: false});
    return false;
  }
  const part = !sameRect(box, {left: rect.left + LIFT_INSET, top: rect.top + LIFT_INSET, right: rect.right - LIFT_INSET, bottom: rect.bottom - LIFT_INSET});
  await PluginCommAPI.lassoElements(box);
  const els: any[] = ok(await PluginCommAPI.getLassoElements()) || [];
  const caught = els.map(e => ({
    type: e && e.type,
    text: e && e.textBox ? e.textBox.textContentFull : undefined,
    rect: e && e.textBox ? e.textBox.textRect : undefined,
  }));
  recycleAll(els);
  const one = caught.length === 1 ? caught[0] : null;
  // The text box's own text and box, when the lasso gives them; by type alone when it doesn't.
  const match = !!one && one.type === 500 && (one.text === undefined || one.text === text) && (!one.rect || near(one.rect, rect));
  if (part || !match) {
    log(what + '.lasso', {text, rect, box: part ? box : 'inside', caught, match});
  }
  if (!match) {
    log(what, {text, done: false});
    if (caught.length) {
      await clearLasso();
    }
  }
  return match;
}

/**
 * Rewrite a label: lasso just it (lassoText), change its text and box with modifyLassoText, end
 * the lasso. The lasso must hold only the label: modifyLassoText refuses a lasso that also holds
 * its line (908, 0.6.0). `marks` is the page's ink as it is now.
 */
export async function rewriteLabel(label: PageLabel, text: string, box: LabelBox, marks: Seg[] = []): Promise<boolean> {
  if (!(await lassoText('label.rewrite', label.text, label.rect, marks))) {
    return false;
  }
  const res: any = await PluginNoteAPI.modifyLassoText(labelPayload(text, box));
  const done = !!ok(res);
  log('label.rewrite', {from: label.text, text, rect: box.rect, side: box.side, done, error: res && res.error});
  await clearLasso();
  return done;
}

function near(a: Rect, b: Rect): boolean {
  return Math.abs(a.left - b.left) <= 3 && Math.abs(a.top - b.top) <= 3 && Math.abs(a.right - b.right) <= 3 && Math.abs(a.bottom - b.bottom) <= 3;
}

/**
 * Read the page until it shows a text box with this text at this box (an edit has landed), then
 * `extra` more reads. No JS timers: they stall while the plugin view is closed. Returns the read
 * that found it, or 0.
 */
export async function awaitText(path: string, page: number, text: string, rect: Rect, extra = 1, maxReads = 10): Promise<number> {
  let found = 0;
  for (let i = 1; i <= maxReads && !found; i++) {
    const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
    if (all.some(el => el && el.type === 500 && el.textBox && el.textBox.textContentFull === text && el.textBox.textRect && near(el.textBox.textRect, rect))) {
      found = i;
    }
    recycleAll(all);
  }
  for (let i = 0; i < extra; i++) {
    const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
    recycleAll(all);
  }
  return found;
}

/** A text box in the drawing, with the box as stored, to put other text back exactly as it was. */
export type DrawingText = PageText & {box: any};

/** A straight line's element: its number on the page, and its pen as stored. */
export type LineEl = {num: number; pen: {type: number; width: number; color: number}};

/** A circle on the page: its centre and radius in px, and its pen as stored. */
export type PageCircle = {c: Point; r: number; pen: {type: number; width: number; color: number}};

/**
 * The drawing above the bottom bar, as a rescale sees it (rescale.ts): its ink, lines and text; each
 * line's element (`lineEls[i]` is `lines[i]`'s), for Draft's Trim; and its circles, for Draft.
 */
export type PageDrawing = Drawing & {texts: DrawingText[]; lineEls: LineEl[]; circles: PageCircle[]};

/** A pen stroke's sample points, thinned to one every 3 px: enough to tell what it touches. */
async function strokeMarks(el: any): Promise<Point[]> {
  const acc = el.stroke && el.stroke.points;
  if (!acc || typeof acc.size !== 'function') {
    return [];
  }
  const n: number = await acc.size();
  const raw: any[] = n > 0 ? await acc.getRange(0, n) : [];
  const kept: Point[] = [];
  for (const q of raw) {
    const last = kept[kept.length - 1];
    if (q && typeof q.x === 'number' && typeof q.y === 'number' && (!last || Math.hypot(q.x - last.x, q.y - last.y) >= 3)) {
      kept.push({x: q.x, y: q.y});
    }
  }
  const end = raw[raw.length - 1];
  if (end && kept.length && (kept[kept.length - 1].x !== end.x || kept[kept.length - 1].y !== end.y)) {
    kept.push({x: end.x, y: end.y});
  }
  return kept;
}

/**
 * A circle or ellipse read from the page: its centre, and its radii in px. The note gives back each
 * axis whole: a circle inserted with radius 287 (as insertGeometry's docs say: a radius) reads back
 * 574 (Draft's circles, on the Nomad, 2026-12-05). ellipseAngle is in radians (the SDK's Geometry docs).
 */
function ellipseOf(g: any): {c: Point; a: number; b: number} | null {
  const c = g.ellipseCenterPoint;
  const a = (Number(g.ellipseMajorAxisRadius) || 0) / 2;
  const b = (Number(g.ellipseMinorAxisRadius) || 0) / 2 || a;
  return c && Number.isFinite(c.x) && Number.isFinite(c.y) && a > 0 ? {c: {x: c.x, y: c.y}, a, b} : null;
}

/** A circle or ellipse as 24 points round it. */
function ellipsePoints(g: any): Point[] {
  const e = ellipseOf(g);
  if (!e) {
    return [];
  }
  const {c, a, b} = e;
  const turn = Number(g.ellipseAngle) || 0;
  const out: Point[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = (i / 24) * 2 * Math.PI;
    const x = a * Math.cos(t);
    const y = b * Math.sin(t);
    out.push({x: c.x + x * Math.cos(turn) - y * Math.sin(turn), y: c.y + x * Math.sin(turn) + y * Math.cos(turn)});
  }
  return out;
}

/**
 * Read the drawing above the bottom bar: its ink (lines, shapes and pen strokes, by their points),
 * its straight lines, and its text boxes, each label matched to its line.
 */
export async function readDrawing(path: string, page: number, pageWidth: number): Promise<PageDrawing> {
  const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
  let ink: Rect | null = null;
  const lines: Seg[] = [];
  const lineEls: LineEl[] = [];
  const circles: PageCircle[] = [];
  const marks: Seg[] = [];
  const trace = (pts: Point[], closed = false, w = 0) => {
    const on = pts.filter(q => q && Number.isFinite(q.x) && Number.isFinite(q.y) && q.y < BAR_TOP);
    for (const q of on) {
      ink = ink
        ? {left: Math.min(ink.left, q.x), top: Math.min(ink.top, q.y), right: Math.max(ink.right, q.x), bottom: Math.max(ink.bottom, q.y)}
        : {left: q.x, top: q.y, right: q.x, bottom: q.y};
    }
    for (let i = 1; i < on.length; i++) {
      marks.push({start: on[i - 1], end: on[i], w});
    }
    if (closed && on.length > 2) {
      marks.push({start: on[on.length - 1], end: on[0], w});
    }
    if (on.length === 1) {
      marks.push({start: on[0], end: on[0], w});
    }
  };
  const texts: DrawingText[] = [];
  try {
    for (const el of all) {
      if (!el) {
        continue;
      }
      if (el.type === 700 && el.geometry) {
        const g = el.geometry;
        const pts: Point[] = Array.isArray(g.points) ? g.points : [];
        const w = inkPx(g.penWidth || el.thickness);
        if (isStraightLine(el) && pts.length >= 2) {
          lines.push({start: {x: pts[0].x, y: pts[0].y}, end: {x: pts[1].x, y: pts[1].y}});
          lineEls.push({num: el.numInPage, pen: {type: g.penType, width: g.penWidth || el.thickness, color: g.penColor}});
          trace(pts.slice(0, 2), false, w);
        } else if (pts.length) {
          trace(pts, g.type === 'GEO_polygon', w);
        } else {
          const e = ellipseOf(g);
          if (e && Math.abs(e.a - e.b) < 0.5 && e.c.y - e.a < BAR_TOP) {
            circles.push({c: e.c, r: e.a, pen: {type: g.penType, width: g.penWidth || el.thickness, color: g.penColor}});
          }
          trace(ellipsePoints(g), true, w);
        }
      } else if (el.type === 0) {
        trace(await strokeMarks(el), false, inkPx(el.thickness));
      }
    }
    for (const el of all) {
      const tb = el && el.type === 500 ? el.textBox : null;
      if (!tb || !tb.textRect || tb.textRect.top >= BAR_TOP) {
        continue;
      }
      const text: string = tb.textContentFull || '';
      const label = !!parseLabel(text);
      const align = Number(tb.textAlign) || 0;
      texts.push({text, rect: {...tb.textRect}, align, label, line: null, box: {...tb, textRect: {...tb.textRect}}});
    }
    const matched = matchLabels(texts, lines, noteScale(all), pageWidth);
    texts.forEach((x, i) => {
      x.line = matched[i];
    });
  } finally {
    recycleAll(all);
  }
  return {ink, lines, marks, texts, lineEls, circles};
}

/**
 * The page's straight lines and its text boxes above the bottom bar: enough to tell which lines are
 * fixed (fixed.ts), quick enough to run after a lasso. Pen strokes aren't read.
 */
export async function readLinesAndText(path: string, page: number): Promise<{lines: Seg[]; texts: {text: string; rect: Rect}[]}> {
  const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
  try {
    const texts: {text: string; rect: Rect}[] = [];
    for (const el of all) {
      const tb = el && el.type === 500 ? el.textBox : null;
      if (tb && tb.textRect && tb.textRect.top < BAR_TOP) {
        texts.push({text: tb.textContentFull || '', rect: {...tb.textRect}});
      }
    }
    return {lines: straightLines(all), texts};
  } finally {
    recycleAll(all);
  }
}

function sameRect(a: Rect, b: Rect): boolean {
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

/**
 * Two label boxes in the same place, to a pixel or two: a text box reads back up to a pixel off
 * where it was written (seen on the Nomad, 2026-12-06), which made Convert rewrite labels that were
 * already right, an Undo step each.
 */
export function sameSpot(a: Rect, b: Rect): boolean {
  const close = (p: number, q: number) => Math.abs(p - q) <= 2;
  return close(a.left, b.left) && close(a.top, b.top) && close(a.right, b.right) && close(a.bottom, b.bottom);
}

/** A page label as Convert left it: its text, where it is, and the exact length it stands for. */
export type KnownLabel = ExactLabel & {rect: Rect};

/**
 * Convert: rewrite the page's labels, circles' ("Ø3ft") too, in another kind, one at a time, each
 * with its own lasso (modifyLassoText), waiting with page reads until each change shows: a lasso
 * made while the note app is still finishing the last one is dropped (0.4.1). One Undo step per
 * label. `known` is what the last Convert left (its `known`): a label still as it left it converts
 * from its exact length, not its rounded text.
 */
export async function convertLabels(
  path: string,
  page: number,
  pageWidth: number,
  to: LabelKind,
  known: KnownLabel[] = [],
): Promise<{labels: number; changed: number; failed: number; known: KnownLabel[]}> {
  const t = Date.now();
  const d = await readDrawing(path, page, pageWidth);
  const labels = d.texts.filter(x => x.label || (x.text.startsWith('Ø') && !!parseLabel(x.text.slice(1))));
  const now: KnownLabel[] = [];
  // Where each text box is: a label's entry moves as it is rewritten, so the next avoids it.
  const boxes = d.texts.map(x => x.rect);
  let changed = 0;
  let failed = 0;
  const report: any[] = [];
  for (const x of labels) {
    const r = convertExact(
      x.text,
      to,
      known.find(e => e.text === x.text && sameSpot(e.rect, x.rect)),
    );
    const text = r ? r.text : x.text;
    const mm = r ? r.mm : 0;
    const k = d.texts.indexOf(x);
    const others = boxes.filter((_, i) => i !== k);
    // A longer label ("609.6mm" for "2ft") can reach another line or label: the first clear spot.
    const box = x.line ? spotFor(x.line, text, clearOf(d.marks, others), d.marks).box : labelBoxFor(x, text, null, x.rect);
    if (text === x.text && sameSpot(box.rect, x.rect)) {
      now.push({text, rect: x.rect, mm});
      continue;
    }
    if (await rewriteLabel({num: 0, text: x.text, rect: x.rect}, text, box, d.marks)) {
      await awaitText(path, page, text, box.rect);
      boxes[k] = box.rect;
      changed++;
      now.push({text, rect: box.rect, mm});
    } else {
      failed++;
      now.push({text: x.text, rect: x.rect, mm});
    }
    report.push({from: x.text, to: text, beside: !!x.line});
  }
  log('page.convert.labels', {page, to, labels: labels.length, report, changed, failed, ms: Date.now() - t});
  return {labels: labels.length, changed, failed, known: now};
}

/** Read the page until no text box is left at `rect`, then one more read. */
async function awaitGone(path: string, page: number, rect: Rect, maxReads = 10): Promise<number> {
  for (let i = 1; i <= maxReads; i++) {
    const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
    const there = all.some(el => el && el.type === 500 && el.textBox && el.textBox.textRect && near(el.textBox.textRect, rect));
    recycleAll(all);
    if (!there) {
      const more: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
      recycleAll(more);
      return i;
    }
  }
  return 0;
}

/**
 * Take a text box off the page: lasso just it (lassoText) and delete it (an editor edit, so Undo
 * restores it). `marks` is the page's ink.
 */
export async function liftText(path: string, page: number, t: {text: string; rect: Rect}, marks: Seg[]): Promise<boolean> {
  const r = t.rect;
  if (!(await lassoText('text.lift', t.text, r, marks))) {
    return false;
  }
  const res: any = await PluginCommAPI.deleteLassoElements();
  const done = !!ok(res);
  if (!done) {
    await clearLasso();
  }
  const reads = done ? await awaitGone(path, page, r) : 0;
  log('text.lift', {text: t.text, done, reads, error: res && res.error});
  return done;
}
