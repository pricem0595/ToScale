/**
 * A page's scale on the Nomad: reading and writing its scale note in the bottom bar. The text calls
 * go through the editor, so Undo works (0.3.1 probe).
 */
import {PluginCommAPI, PluginFileAPI, PluginNoteAPI} from 'sn-plugin-lib';
import {errorText, log} from './log';
import {BAR_TOP, Rect, SCALE_NOTE_FONT, SCALE_NOTE_RECT, findScaleNote, scaleNoteText} from './pageLayout';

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
 * No JS timers here: they stall while the plugin view is closed (seen early on, and again in 0.4.4,
 * where a 100 ms wait never ended and the scale change stopped halfway). Waiting is done with
 * page reads, which also check the result.
 */

/**
 * The scale note's new text box, built from ToScale's own values. getLassoText's box can't be sent
 * back: it reports the note's font size as 398 for the 30 it was inserted with (0.4.2), so the
 * note would come back huge.
 */
/**
 * Whether the page has nothing on it but its bottom bar's text (the scale note): no pen strokes,
 * lines, shapes, pictures or text above the bar. Only then can its scale change.
 */
export async function pageIsEmpty(path: string, page: number): Promise<boolean> {
  const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
  const drawn = all.filter(el => !(el && el.type === 500 && el.textBox && el.textBox.textRect && el.textBox.textRect.top >= BAR_TOP));
  recycleAll(all);
  return drawn.length === 0;
}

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
