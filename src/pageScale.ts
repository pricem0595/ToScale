/**
 * A page's scale on the Nomad: reading and writing its scale note, and resizing the drawing when
 * the scale changes. Every call here was tried in the 0.3.1 probe (PLAN.md, Phase 3b): the lasso
 * resize and the text calls keep Undo; lassoing the area above the bar leaves the note out.
 */
import {PluginCommAPI, PluginFileAPI, PluginNoteAPI} from 'sn-plugin-lib';
import {errorText, log} from './log';
import {
  BAR_TOP,
  ORIGIN,
  Rect,
  contentFits,
  SCALE_NOTE_FONT,
  SCALE_NOTE_RECT,
  fitsDrawingArea,
  findScaleNote,
  nearRect,
  scaleNoteText,
  scaledAbout,
  scaledRect,
} from './pageLayout';

const ok = (r: any) => (r && r.success ? r.result : undefined);

function recycleAll(list: any[]) {
  for (const el of list) {
    if (el && el.uuid) {
      PluginCommAPI.recycleElement(el.uuid);
    }
  }
}

export type PageScale = {scaleN: number; noteRect: Rect} | null;

/** The page's scale note, or null if the page has none yet. */
export async function readPageScale(path: string, page: number): Promise<PageScale> {
  const t = Date.now();
  const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
  const texts = all
    .filter(el => el && el.type === 500 && el.textBox)
    .map(el => ({content: el.textBox.textContentFull, rect: el.textBox.textRect}));
  recycleAll(all);
  const found = findScaleNote(texts);
  log('page.scale', {page, scaleN: found ? found.scaleN : null, elements: all.length, ms: Date.now() - t});
  return found ? {scaleN: found.scaleN, noteRect: found.rect} : null;
}

/** Put a new scale note in the bottom bar. */
export async function insertScaleNote(n: number): Promise<boolean> {
  const res: any = await PluginNoteAPI.insertText({
    textContentFull: scaleNoteText(n),
    textRect: SCALE_NOTE_RECT,
    fontSize: SCALE_NOTE_FONT,
    textAlign: 2,
    textBold: 0,
    textItalics: 0,
    textFrameWidthType: 0,
    textFrameStyle: 0,
    textEditable: 1,
  });
  const done = !!ok(res);
  log('page.note.insert', {n, done});
  return done;
}

export async function clearLasso() {
  try {
    await PluginCommAPI.setLassoBoxState(2);
  } catch (e) {
    log('lasso.clear.throw', errorText(e));
  }
}

/**
 * No JS timers here: they stall while the plugin view is closed (Phase 1, and again in 0.4.4,
 * where a 100 ms wait never ended and the scale change stopped halfway). Waiting is done with
 * page reads, which also check the result.
 */

/** The drawing's bounds as stored on the page (lines and text boxes above the bar), for the log. */
export async function drawingBounds(path: string, page: number): Promise<Rect | null> {
  const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
  let box: Rect | null = null;
  const add = (x: number, y: number) => {
    if (typeof x !== 'number' || typeof y !== 'number' || y >= BAR_TOP) {
      return;
    }
    box = box
      ? {left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, x), bottom: Math.max(box.bottom, y)}
      : {left: x, top: y, right: x, bottom: y};
  };
  for (const el of all) {
    if (el && el.type === 700 && el.geometry && Array.isArray(el.geometry.points)) {
      el.geometry.points.forEach((p: any) => add(p.x, p.y));
    } else if (el && el.type === 500 && el.textBox && el.textBox.textRect) {
      const r = el.textBox.textRect;
      add(r.left, r.top);
      add(r.right, r.bottom);
    }
  }
  recycleAll(all);
  return box;
}

/**
 * The scale note's new text box, built from ToScale's own values. getLassoText's box can't be sent
 * back: it reports the note's font size as 398 for the 30 it was inserted with (0.4.2), so the
 * note would come back huge.
 */
function noteBox(n: number) {
  // Always the standard box, which also puts a 0.6.5–0.6.8 note's wider box back.
  return {
    textContentFull: scaleNoteText(n),
    textRect: SCALE_NOTE_RECT,
    fontSize: SCALE_NOTE_FONT,
    textAlign: 2,
    textBold: 0,
    textItalics: 0,
    textFrameWidthType: 0,
    textFrameStyle: 0,
    textEditable: 1,
  };
}

/**
 * Change the existing scale note's text: lasso just the note and modify it, then end the lasso.
 * Only call this once the page has settled: a lasso made while the note app is still applying an
 * earlier lasso close is dropped (904 "No lasso action has been performed", 0.4.1–0.4.2). Worked
 * in 0.4.5. Never with modifyPageElements: page-written text boxes crashed the note app (0.6.0).
 */
export async function rewriteScaleNote(rect: Rect, n: number): Promise<boolean> {
  const lassoed: any = await PluginCommAPI.lassoElements(rect);
  const boxes: any[] = (ok(lassoed) && ok(await PluginNoteAPI.getLassoText())) || [];
  const texts = boxes.map(b => b && b.textContentFull);
  if (boxes.length !== 1) {
    log('page.note.rewrite', {n, lassoed, texts, done: false});
    await clearLasso();
    return false;
  }
  const res: any = await PluginNoteAPI.modifyLassoText(noteBox(n));
  log('page.note.rewrite', {n, texts, res});
  await clearLasso();
  return !!ok(res);
}

export type ResizeResult ='resized' | 'empty' | 'nofit' | 'failed' | 'unconfirmed';

/**
 * Read the page until the stored drawing matches `expected` (the resize has been applied), at
 * most `maxReads` times. Ending the lasso is what applies a resize, and the note app takes about
 * half a second to do it (0.4.4 log). Without lines or text boxes to measure, a few reads only
 * give it time.
 */
async function awaitBounds(path: string, page: number, expected: Rect | null, factor: number, maxReads = 30) {
  let after: Rect | null = null;
  for (let reads = 1; reads <= maxReads; reads++) {
    after = await drawingBounds(path, page);
    if (!expected ? reads >= 4 : after !== null && nearRect(after, expected, factor)) {
      await drawingBounds(path, page); // one more read, to let the note app finish
      return {matched: !!expected, reads, after};
    }
  }
  return {matched: false, reads: maxReads, after};
}

/**
 * Resize everything above the bottom bar by `factor` about the template's origin (pageLayout.ORIGIN),
 * and end the lasso so the resize is applied. The note app maps the lasso box onto the box it is
 * given, so scaling the box about the origin scales its contents about it. Refuses, without
 * changing anything, if the result would run off the page, under the toolbar or under the bar:
 * judged by `ink`, the drawing's own extent, when given (pageLayout.contentFits), else by the box.
 * Then the box itself may run off the page (`offPage` in the log): whether the note app accepts
 * that was first tried in 0.7.2. Returns once the page shows the new size.
 */
export async function resizeDrawing(
  factor: number,
  path: string,
  page: number,
  pageWidth: number,
  ink: Rect | null = null,
): Promise<{result: ResizeResult; from?: Rect; to?: Rect; before?: Rect | null; after?: Rect | null}> {
  const t = Date.now();
  const before = await drawingBounds(path, page);
  const lassoed = ok(await PluginCommAPI.lassoElements({left: 0, top: 0, right: pageWidth, bottom: BAR_TOP}));
  const list: any[] = (lassoed && ok(await PluginCommAPI.getLassoElements())) || [];
  const count = list.length;
  recycleAll(list);
  const from: Rect | undefined = count ? ok(await PluginCommAPI.getLassoRect()) : undefined;
  if (!from) {
    log('page.resize', {factor, lassoed, count, result: 'empty'});
    await clearLasso();
    return {result: 'empty'};
  }
  const to = scaledRect(from, factor);
  const offPage = !fitsDrawingArea(to);
  if (ink ? !contentFits(ink, factor) : offPage) {
    log('page.resize', {factor, count, from, to, ink, result: 'nofit'});
    await clearLasso();
    return {result: 'nofit', from, to};
  }
  const done = !!ok(await PluginCommAPI.resizeLassoRect(to));
  await clearLasso(); // this applies the resize
  if (!done) {
    log('page.resize', {factor, count, from, to, offPage, result: 'failed'});
    return {result: 'failed', from, to};
  }
  const expected = before ? scaledAbout(before, ORIGIN.x, ORIGIN.y, factor) : null;
  const check = await awaitBounds(path, page, expected, factor);
  const result: ResizeResult = check.matched || !expected ? 'resized' : 'unconfirmed';
  log('page.resize', {factor, count, from, to, offPage, before, expected, after: check.after, reads: check.reads, result, ms: Date.now() - t});
  return {result, from, to, before, after: check.after};
}
