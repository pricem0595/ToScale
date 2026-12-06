/**
 * ToScale's flows. Set length, Set fixed and Unfix act on a lassoed line (the lasso toolbar's ⋯
 * menu), the settings card holds the units and scales, and Draft mode (at the end) draws lines live.
 *
 * Fixed lines (fixed.ts): Set length keeps the end of the line that lies on a fixed line and moves
 * the other. While ToScale is on (its settings' Active switch), after each pen lift it looks for a
 * lasso and, when it holds one straight line, shows only the buttons that fit it: a disabled plugin
 * button is left out of the lasso menu (0.10.0 probe on the Nomad). Each button also checks the line
 * itself when tapped.
 */
import {NativeModules} from 'react-native';
import {PluginCommAPI, PluginFileAPI, PluginManager} from 'sn-plugin-lib';
import {DASH_INK_PX, DraftTool, Pen, dashPen, dashSegs, doors, draftStep, dropDots, joinDashes, leafPen, notePen, segsOf, toolNamed} from './draft';
import {PageText, Seg, clearOf, findSeg, inkPx, spotFor} from './drawing';
import {ANCHOR, anchorLines, fixedLines, lassoButtons, lengthPlan} from './fixed';
import {MIN_LINE_PX, Point, Unit, cardSide, distance, insidePage, lengthToPx, pxPerMm, resizeLine} from './geometry';
import {Entry, entryText, entryValue} from './keypad';
import {PageLine, awaitLine, findLine, isStraightLine, readLine, selectLine, setLinePoints} from './lineOps';
import {errorText, log} from './log';
import {PageCircle, PageDrawing, convertLabels, findLineLabel, insertLabel, liftText, readDrawing, readLinesAndText, rewriteLabel} from './labelOps';
import {LabelBox, LabelKind, entryKind, labelText, placeLabelClear} from './labels';
import type {Rect} from './pageLayout';
import {insertScaleNote, pageIsEmpty, readPageScale, rewriteScaleNote} from './pageScale';
import {NO_PERMISSION, permissionGate} from './permissions';
import {nextSides, scaleText} from './settings';
import {getSettings, updateSettings} from './settingsStore';
import {DraftLabel, isSheet, store} from './store';
import {Ink, inkGeometry, inkPoints, makeSticker, placeSticker} from './sticker';

/** The lasso menu's buttons (registered in index.js). */
export const SET_LENGTH_BUTTON = 20;
export const SET_FIXED_BUTTON = 21;
export const UNFIX_BUTTON = 22;
/** Plugins menu > Draft (0.9.0). Hidden while ToScale is off, like the lasso buttons. */
export const DRAFT_BUTTON = 30;

const SCREEN_HEIGHT = 1872;
const PEN = 2;
const ACTION_UP = 1;

/** A card is open or an edit is running; lifts and button taps are ignored until it ends. */
let busy = false;
/** Set while an edit is being applied, so the view closing doesn't count as a cancel. */
let applying = false;
/** Checks ToScale's file permissions; with true, asks for missing ones (permissions.ts). */
const ensurePermissions = permissionGate(PluginManager, log);

/** Draft mode's session (0.9.0, at the end of this file), or null when it isn't open. */
type DraftSession = {
  path: string;
  page: number;
  scaleN: number;
  unit: Unit;
  /** The page has a scale note; if not, Done writes one first. */
  pinned: boolean;
  pen: Pen;
  /** The page's ink and text boxes when Draft opened, plus what Draft added since: for label spots. */
  marks: Seg[];
  taken: Rect[];
  /**
   * This session's lines, by DraftView's id: lines drawn, and pieces Trim left. They stay in Draft's
   * view, labels too, until Done writes them (writeSession).
   */
  drawn: DraftLine[];
  /**
   * The page's lines Draft's view was given (view.segs), by index: what Trim needs to change one,
   * or null for one Trim leaves alone (a dashed line, a door's leaf).
   */
  segs: (PageSeg | null)[];
  /** The page's circles Draft's view was given (view.circles), by index: Offset copies them in their pen. */
  circles: PageCircle[];
  /** The session's steps, oldest first, as DraftView has them: Draft's Undo takes back the last. */
  steps: DraftStep[];
  /** Lines, labels or the scale note that Done couldn't write. */
  failed: number;
  /** Counts changes to `drawn`: lines drawn, trims, and undos. */
  version: number;
  /** The last sticker built from them (buildSticker), at `version`, or null. */
  built: {version: number; path: string | null; info: any} | null;
  /** The background build, while one runs. */
  building: Promise<void> | null;
};
let draft: DraftSession | null = null;

const ok = (r: any) => (r && r.success ? r.result : undefined);

// ---------- The lasso menu: which buttons it shows ----------

type Shown = {setLength: boolean; setFixed: boolean; unfix: boolean};
const EVERY_BUTTON: Shown = {setLength: true, setFixed: true, unfix: true};
/** What ToScale last told the note app; all three are on until the first lasso is checked. */
let shown: Shown = {...EVERY_BUTTON};
/** Counts pen lifts, so a slow check gives way to the next one. */
let liftCount = 0;
/**
 * How long after a pen lift ToScale looks for the lasso it may have closed. The note app makes the
 * lasso a moment after the lift (345 ms in Matt's pen test, 2026-12-04), and the ⋯ menu lists its
 * buttons about 30 ms after the tap that opens it. A check made only at the lift found no lasso, so
 * the buttons were set by the next lift (the tap on ⋯), too late for that menu: one lasso behind.
 */
const LASSO_WAIT_MS = 1200;
const LASSO_POLL_MS = 80;
/** A native wait (WaitModule.kt): JS timers stall while the plugin view is closed. */
const Wait: {wait(ms: number): Promise<void>} | undefined = NativeModules.ToScaleWait;

/** The button changes, one after another, so two checks never interleave theirs. */
let buttonQueue: Promise<void> = Promise.resolve();

/** Turn the lasso buttons on or off (a button that's off is left out of the lasso menu). */
function showButtons(want: Shown): Promise<void> {
  const run = async () => {
    const ids: [keyof Shown, number][] = [
      ['setLength', SET_LENGTH_BUTTON],
      ['setFixed', SET_FIXED_BUTTON],
      ['unfix', UNFIX_BUTTON],
    ];
    for (const [k, id] of ids) {
      if (shown[k] !== want[k]) {
        await PluginManager.setButtonState(id, want[k]);
        shown = {...shown, [k]: want[k]};
      }
    }
  };
  buttonQueue = buttonQueue.then(run, run);
  return buttonQueue;
}

const NO_BUTTON: Shown = {setLength: false, setFixed: false, unfix: false};
/** The pen listener while ToScale is on; null while it's off. */
let motion: {remove(): void} | null = null;
/** What ToScale last told the host about the Draft button; null until it's set at boot. */
let draftButtonOn: boolean | null = null;

/** Show or hide Plugins menu > Draft, in the same queue as the lasso buttons. */
function showDraftButton(on: boolean): Promise<void> {
  const run = async () => {
    if (draftButtonOn !== on) {
      await PluginManager.setButtonState(DRAFT_BUTTON, on);
      draftButtonOn = on;
    }
  };
  buttonQueue = buttonQueue.then(run, run);
  return buttonQueue;
}

/**
 * ToScale on: listen to the pen, show the lasso buttons that fit each lasso (all three until one is
 * checked, so each still works and explains itself if lifts are never heard), and offer Draft. Off:
 * stop listening, which unregisters the listener with the host so it stops sending ToScale pen
 * events, and hide Draft and the lasso buttons. Only the settings button stays, to turn it back on
 * (Matt, 2026-12-04: Draft is part of ToScale, so it goes off with it).
 */
function watch(on: boolean): Promise<void> {
  if (on && !motion) {
    motion = PluginManager.registerMotionListener(1, {onMsg: onMotion});
  } else if (!on && motion) {
    motion.remove();
    motion = null;
    liftCount++; // a check still running gives way
  }
  showButtons(on ? EVERY_BUTTON : NO_BUTTON);
  return showDraftButton(on);
}

/**
 * At boot, once the buttons are registered and the settings read. The host may remember each
 * button's last state, so every one is set.
 */
export function startWatching() {
  const on = getSettings().enabled;
  shown = on ? {...NO_BUTTON} : {...EVERY_BUTTON};
  draftButtonOn = null;
  watch(on).catch(e => log('lasso.buttons.throw', errorText(e)));
  log('watch', {on, wait: !!Wait});
}

/** Settings > Active: On or Off (Matt, 2026-12-04: nothing should run when it isn't needed). */
export function setEnabled(on: boolean) {
  if (getSettings().enabled === on) {
    return;
  }
  updateSettings(x => ({...x, enabled: on}));
  watch(on).catch(e => log('lasso.buttons.throw', errorText(e)));
  log('watch', {on});
}

/**
 * Every pen lift on the page (the motion listener sees each one). If it closed a lasso round one
 * straight line, show the buttons that fit that line; any other lasso gets all three.
 */
function onMotion(ev: any) {
  if (!ev || ev.toolType !== PEN || ev.action !== ACTION_UP || busy || draft) {
    return;
  }
  const n = ++liftCount;
  checkLasso(n).catch(e => log('lasso.buttons.throw', errorText(e)));
}

const total = (counts: any) => Object.values(counts || {}).reduce((a: number, v) => a + (typeof v === 'number' ? v : 0), 0);

async function checkLasso(n: number) {
  const t = Date.now();
  let counts: any = null;
  let reads = 0;
  let reset = false;
  while (n === liftCount && !busy) {
    reads++;
    // This runs after every stroke, handwriting included: no lasso is the usual answer, not an error.
    let c: any = null;
    try {
      c = ok(await PluginCommAPI.getLassoElementTypeCounts());
    } catch {
      c = null;
    }
    if (total(c) > 0) {
      counts = c;
      break;
    }
    // No lasso (yet): every button on, so a menu opened before this check ends lists all three
    // (each explains itself) rather than the buttons that fitted the last lasso.
    if (!reset) {
      reset = true;
      await showButtons(EVERY_BUTTON);
    }
    if (!Wait || Date.now() - t >= LASSO_WAIT_MS) {
      break;
    }
    await Wait.wait(LASSO_POLL_MS);
  }
  if (!counts || n !== liftCount || busy) {
    return;
  }
  const found = Date.now() - t;
  let want = EVERY_BUTTON;
  let line = -1;
  if (counts.straightLineNum === 1) {
    const geos: any[] = ok(await PluginCommAPI.getLassoGeometries()) || [];
    const g = geos.find(x => x && x.type === 'straightLine');
    const path = ok(await PluginCommAPI.getCurrentFilePath());
    const page = ok(await PluginCommAPI.getCurrentPageNum());
    if (g && typeof path === 'string' && typeof page === 'number') {
      const r = await readLinesAndText(path, page);
      line = findSeg({start: g.points[0], end: g.points[1]}, r.lines, 3);
      if (line >= 0) {
        want = lassoButtons(line, r.lines, fixedLines(r.texts, r.lines));
      }
    }
  }
  if (n !== liftCount || busy) {
    return;
  }
  await showButtons(want);
  log('lasso.buttons', {reads, found, lines: counts.straightLineNum, items: total(counts), line, want, ms: Date.now() - t});
}

// ---------- Cards ----------

/** Plugin view lifecycle: state 3 means the view closed. Unless an edit is running, that's a cancel. */
export function onLife(msg: any) {
  if (!msg || msg.state !== 3 || applying) {
    return;
  }
  if (draft) {
    // The view closed under Draft mode (not through Done): write what was drawn all the same.
    log('draft.closed');
    endDraft(false);
    return;
  }
  if (busy) {
    log('view.closed');
    finish();
  } else if (store.get().mode === 'settings') {
    store.set({mode: 'idle'});
  }
}

async function showMessage(message: string) {
  store.set({mode: 'message', message});
  await PluginManager.showPluginView();
}

/** OK on a message card. */
export async function dismissMessage() {
  finish();
  await PluginManager.closePluginView();
}

function finish() {
  busy = false;
  draft = null;
  store.set({mode: 'idle', line: null, error: null, draft: null});
  PluginCommAPI.clearElementCache();
}

/** Cancel, ✕, or a tap outside the card: leave the line as it is. */
export async function cancel() {
  if (applying) {
    return;
  }
  finish();
  await PluginManager.closePluginView();
}

// ---------- The lasso buttons ----------

/**
 * The line a lasso button was tapped for. The buttons are registered with showType 1, so the host
 * has already opened the view and blocked the pen: a card or message replaces the empty view. The
 * lasso must hold exactly one straight line (its label and anchor may come too); anything else gets
 * a message. The user's lasso is ended here, while the card is up: ToScale's own lasso comes later,
 * and one made right after another ends can be dropped (0.4.1).
 */
async function lassoedLine(button: string): Promise<PageLine | null> {
  if (busy) {
    log('lasso.busy', {button});
    return null;
  }
  busy = true;
  try {
    if (!(await ensurePermissions(true))) {
      store.set({mode: 'message', message: NO_PERMISSION});
      return null;
    }
    const list: any[] = ok(await PluginCommAPI.getLassoElements()) || [];
    const lines = list.filter(isStraightLine).map(el => el.numInPage);
    log('lasso.pick', {button, count: list.length, types: list.map(el => el && el.type), lines});
    list.forEach(el => el && el.uuid && PluginCommAPI.recycleElement(el.uuid));
    const ended: any = await PluginCommAPI.setLassoBoxState(2);
    log('lasso.ended', {ok: !!ok(ended)});
    if (lines.length !== 1) {
      store.set({
        mode: 'message',
        message: lines.length === 0 ? `Lasso a straight line, then tap ${button}.` : `Lasso just one straight line, then tap ${button}.`,
      });
      return null;
    }
    const line = await readLine(lines[0]);
    if (!line) {
      store.set({mode: 'message', message: "Couldn't read the lassoed line. Nothing was changed."});
    }
    return line;
  } catch (e) {
    log('lasso.pick.throw', errorText(e));
    store.set({mode: 'message', message: 'Something went wrong. Nothing was changed.'});
    return null;
  }
}

const NOT_SET: Record<string, string> = {
  free:
    "Set length moves a line away from a fixed line, and this one doesn't touch one. " +
    'Fix the line it should grow from first: lasso that line and tap Set fixed.',
  both: 'Both ends of this line are on fixed lines, so neither end can move. Unfix one of them first.',
  fixed: 'This line is fixed. To change its length, lasso it and tap Unfix first.',
  gone: "Couldn't find the lassoed line on the page. Nothing was changed.",
};

/** The lasso menu's Set length: the keypad, for a line with one end on a fixed line. */
export async function setLengthFromLasso() {
  const line = await lassoedLine('Set length');
  if (!line) {
    return;
  }
  try {
    const r = await readLinesAndText(line.path, line.page);
    const i = findSeg({start: line.start, end: line.end}, r.lines, 3);
    const plan = i < 0 ? {refused: 'gone' as const} : lengthPlan(i, r.lines, fixedLines(r.texts, r.lines));
    log('lasso.setLength', {num: line.num, plan});
    if ('refused' in plan) {
      store.set({mode: 'message', message: NOT_SET[plan.refused]});
      return;
    }
    // The page's scale is its scale note. A page without one uses the scale last picked in the
    // settings, which the first Set pins by adding the note.
    const s = getSettings();
    const ps = await readPageScale(line.path, line.page);
    store.set({
      mode: 'prompt',
      promptId: store.get().promptId + 1,
      line,
      keepEnd: plan.keep === 'end',
      unit: s.unit,
      scaleN: ps ? ps.scaleN : s.defaultScaleN,
      pinned: !!ps,
      side: cardSide(Math.min(line.start.y, line.end.y), Math.max(line.start.y, line.end.y), SCREEN_HEIGHT),
      error: null,
    });
    log('prompt.show', {num: line.num, keep: plan.keep, side: store.get().side});
  } catch (e) {
    log('lasso.setLength.throw', errorText(e));
    store.set({mode: 'message', message: 'Something went wrong. Nothing was changed.'});
  }
}

const REASONS: Record<string, string> = {
  empty: 'Type a length',
  invalid: 'Not a length',
  zero: 'The length must be more than 0',
};

/** Set on the keypad. Problems with the input keep the card open with a message. */
export async function submit(entry: Entry) {
  const {line, unit, scaleN, pinned, keepEnd} = store.get();
  if (!line || applying) {
    return;
  }
  const text = entryText(entry, unit);
  const parsed = entryValue(entry, unit);
  if (!parsed.ok) {
    store.set({error: REASONS[parsed.reason]});
    return;
  }
  const px = lengthToPx(parsed.value, unit, scaleN, pxPerMm(line.pageWidth));
  if (px < MIN_LINE_PX) {
    store.set({error: `Too short to draw at ${scaleText(scaleN)}`});
    return;
  }
  const preview = keepEnd ? resizeLine(line.end, line.start, px) : resizeLine(line.start, line.end, px);
  if (!preview || !insidePage(preview, line.pageWidth, line.pageHeight)) {
    store.set({error: 'Too long: the line would run off the page'});
    return;
  }

  const label = labelText(parsed.value, entryKind(entry, unit));

  applying = true;
  try {
    await PluginManager.closePluginView();
    // Re-read before selecting: confirms the line is still there, and gives the note the same
    // settling time it had in the probe (a page read between closing the view and the lasso).
    const fresh = await readLine(line.num, 3);
    if (!fresh) {
      await showMessage('The line has changed or gone. Nothing was changed.');
      return;
    }
    const old = await findLineLabel(fresh);
    // The page as it is, for the label's spot below; read before the lasso, so nothing runs between
    // selecting the line and changing it.
    const d = await readDrawing(fresh.path, fresh.page, fresh.pageWidth);
    if (!pinned) {
      // Before the line edit, so the first Undo reverses the line and the page keeps its scale.
      await insertScaleNote(scaleN);
    }
    const g = await selectLine(fresh);
    if (!g) {
      await showMessage("Couldn't select just this line (another line lies on top of it). Nothing was changed.");
      return;
    }
    // Compute from the editor's own copy of the points: it can differ from the page copy by a
    // pixel, and mixing the two would tilt a vertical or horizontal line. The end on the fixed line
    // stays where it is.
    const [p0, p1] = g.points;
    const moved = keepEnd ? resizeLine(p1, p0, px) : resizeLine(p0, p1, px);
    if (!moved || !insidePage(moved, line.pageWidth, line.pageHeight)) {
      await PluginCommAPI.setLassoBoxState(2);
      await showMessage('Too long: the line would run off the page. Nothing was changed.');
      return;
    }
    const seg = keepEnd ? {start: moved, end: p1} : {start: p0, end: moved};
    // The label's spot avoids the page's other ink and text (Matt, 2026-12-02): the line itself as
    // it will be, not as drawn, and not this line's old label, which is being replaced.
    const was = findSeg({start: fresh.start, end: fresh.end}, d.marks, 3);
    const marks = [...d.marks.filter((_, i) => i !== was), {...seg, w: inkPx(g.penWidth)}];
    const taken = d.texts.filter(t => !(old && Math.abs(t.rect.left - old.rect.left) <= 3 && Math.abs(t.rect.top - old.rect.top) <= 3)).map(t => t.rect);
    const spot = spotFor(seg, label, clearOf(marks, taken), marks);
    const box = spot.box;
    const done = await setLinePoints(g, seg.start, seg.end);
    log('submit', {text, label, value: parsed.value, unit, scaleN, px: Math.round(px * 10) / 10, keepEnd, seg, side: box.side, clear: spot.clear, done});
    if (!done) {
      await showMessage('The Nomad refused the change. Nothing was changed.');
      return;
    }
    // The label after the line, so the first Undo takes back the label and the second the line.
    // Lasso edits need the lasso to hold only the element they change (0.6.0: 908 and 909 with a
    // line and its label lassoed together), so an old label gets its own lasso, once the page
    // shows the new line.
    let labelled: boolean;
    if (old) {
      const reads = await awaitLine(fresh.path, fresh.page, seg.start, seg.end, 1);
      labelled = await rewriteLabel(old, label, box, marks);
      if (!labelled) {
        await awaitLine(fresh.path, fresh.page, seg.start, seg.end, 4);
        labelled = await rewriteLabel(old, label, box, marks);
      }
      log('label.after', {reads, labelled});
    } else {
      labelled = await insertLabel(label, box);
    }
    if (!labelled) {
      await showMessage(old ? "The line is set, but its old label couldn't be updated." : "The line is set, but its label couldn't be written.");
    }
  } catch (e) {
    log('submit.throw', errorText(e));
    await showMessage('Something went wrong; the line may not have changed.');
  } finally {
    applying = false;
    if (store.get().mode !== 'message') {
      finish();
    }
  }
}

/**
 * The lasso menu's Set fixed: write the anchor beside the line, where a label would go and clear of
 * the page's ink and text, at a spot where it is nearer this line than any other (the anchor
 * belongs to the nearest line). One Undo removes it.
 */
export async function setFixedFromLasso() {
  const line = await lassoedLine('Set fixed');
  if (!line) {
    return;
  }
  applying = true;
  try {
    const d = await readDrawing(line.path, line.page, line.pageWidth);
    const i = findSeg({start: line.start, end: line.end}, d.lines, 3);
    if (i < 0) {
      store.set({mode: 'message', message: NOT_SET.gone});
      return;
    }
    if (fixedLines(d.texts, d.lines).has(i)) {
      store.set({mode: 'message', message: 'This line is already fixed.'});
      return;
    }
    const base = clearOf(d.marks, d.texts.map(t => t.rect));
    const own = (r: Rect) => base(r) && anchorLines([{text: ANCHOR, rect: r}], d.lines)[0] === i;
    const spot = spotFor(d.lines[i], ANCHOR, own, d.marks);
    store.set({mode: 'idle'});
    await PluginManager.closePluginView();
    const done = await insertLabel(ANCHOR, spot.box);
    log('fixed.set', {num: line.num, line: d.lines[i], rect: spot.box.rect, clear: spot.clear, done});
    if (!done) {
      await showMessage("Couldn't write the anchor. The line isn't fixed.");
    }
  } catch (e) {
    log('fixed.set.throw', errorText(e));
    await showMessage('Something went wrong. The line may not be fixed.');
  } finally {
    applying = false;
    if (store.get().mode !== 'message') {
      finish();
    }
  }
}

/** The lasso menu's Unfix: delete the line's anchor (one Undo puts it back). */
export async function unfixFromLasso() {
  const line = await lassoedLine('Unfix');
  if (!line) {
    return;
  }
  applying = true;
  try {
    const d = await readDrawing(line.path, line.page, line.pageWidth);
    const i = findSeg({start: line.start, end: line.end}, d.lines, 3);
    const of = anchorLines(d.texts, d.lines);
    const anchors = i < 0 ? [] : d.texts.filter((_, k) => of[k] === i);
    if (!anchors.length) {
      store.set({mode: 'message', message: "This line isn't fixed."});
      return;
    }
    store.set({mode: 'idle'});
    await PluginManager.closePluginView();
    let gone = 0;
    for (const t of anchors) {
      // The user's lasso has just ended: a lasso made straight after can be dropped, so a second try.
      if ((await liftText(line.path, line.page, t, d.marks)) || (await liftText(line.path, line.page, t, d.marks))) {
        gone++;
      }
    }
    log('fixed.unfix', {num: line.num, anchors: anchors.length, gone});
    if (gone < anchors.length) {
      await showMessage("Couldn't remove the anchor. Lasso the anchor itself and delete it.");
    }
  } catch (e) {
    log('fixed.unfix.throw', errorText(e));
    await showMessage('Something went wrong. The line may still be fixed.');
  } finally {
    applying = false;
    if (store.get().mode !== 'message') {
      finish();
    }
  }
}

// ---------- Settings ----------

/**
 * ToScale's toolbar button (Plugins menu, inside a note). It's registered with showType 1, so the
 * host has already opened the view: show the settings at once (an empty view could not be
 * closed), then fill in the page.
 */
export async function openSettings() {
  store.set({mode: 'settings', sheet: 'loading', error: null});
  // The units work without permissions (the settings file is ToScale's own); the page part needs
  // them.
  if (!(await ensurePermissions(true))) {
    store.set({sheet: 'denied'});
    return;
  }
  const path = ok(await PluginCommAPI.getCurrentFilePath());
  const page = ok(await PluginCommAPI.getCurrentPageNum());
  if (typeof path !== 'string' || typeof page !== 'number') {
    log('settings.open', {path, page, error: 'no page'});
    store.set({sheet: null});
    return;
  }
  const size = ok(await PluginFileAPI.getPageSize(path, page)) || {};
  const ps = await readPageScale(path, page);
  const sheet = {path, page, width: size.width || 1404, scaleN: ps ? ps.scaleN : null, noteRect: ps ? ps.noteRect : null, empty: null};
  store.set({sheet});
  // Once ToScale has used the page (it has a scale note), its scale can change only while nothing
  // is drawn on it (Matt, 2026-12-04: no rescaling).
  const empty = await pageIsEmpty(path, page);
  const now = store.get().sheet;
  if (isSheet(now) && now.path === path && now.page === page) {
    store.set({sheet: {...now, empty}});
  }
  log('settings.open', {path, page, scaleN: sheet.scaleN, empty});
}

/** The scale picked is also the one new pages start at (Matt, 2026-12-04: one scale setting). */
const pickScale = (n: number) => updateSettings(x => ({...x, defaultScaleN: n}));

/**
 * Settings > Scale for this page. A page ToScale hasn't used yet (no scale note, handwriting or
 * not) takes the picked scale when ToScale first draws or sets a line on it, as new pages do: only
 * the setting changes (Matt, 2026-12-04). A page ToScale has used keeps its scale once it has a
 * drawing; while it's empty, its scale note is rewritten.
 */
export async function changePageScale(newN: number) {
  const sheet = store.get().sheet;
  if (!isSheet(sheet) || busy) {
    return;
  }
  if (sheet.scaleN === null) {
    pickScale(newN);
    log('page.scale', {page: sheet.page, newN, noted: false});
    return;
  }
  if (sheet.empty !== true) {
    log('page.scale', {page: sheet.page, newN, refused: sheet.empty === null ? 'unchecked' : 'drawn'});
    return;
  }
  if (sheet.scaleN === newN) {
    pickScale(newN);
    return;
  }
  busy = true;
  applying = true; // closing the view below must not count as a cancel (onLife)
  store.set({mode: 'idle'});
  await PluginManager.closePluginView();
  try {
    const noted = sheet.noteRect ? await rewriteScaleNote(sheet.noteRect, newN) : await insertScaleNote(newN);
    // Read the note back: a call's own result has been wrong before (0.4.3).
    const now = await readPageScale(sheet.path, sheet.page);
    const shownN = now ? now.scaleN : null;
    log('page.scale', {page: sheet.page, from: sheet.scaleN, newN, noted, shown: shownN});
    if (shownN === newN) {
      pickScale(newN);
    } else {
      await showMessage(`Couldn't write the page's scale note. The page is still at ${scaleText(sheet.scaleN)}.`);
    }
  } catch (e) {
    log('page.scale.throw', errorText(e));
    await showMessage("Something went wrong; the page's scale may not have changed.");
  } finally {
    applying = false;
    if (store.get().mode !== 'message') {
      finish();
    }
  }
}

/**
 * Settings > Custom, for the open page. Returns why it can't change, or null when the change has
 * started (the view closes) or there is nothing to do.
 */
export function changePageScaleCustom(n: number): string | null {
  const sheet = store.get().sheet;
  if (!isSheet(sheet) || (sheet.scaleN !== null && sheet.empty === null)) {
    return 'Still reading the page';
  }
  if (sheet.scaleN !== null && !sheet.empty) {
    return 'The page has a drawing: its scale stays';
  }
  changePageScale(n);
  return null;
}

/**
 * Convert (settings): rewrite every ToScale label on the open page in inches, ft + in or mm, one
 * label at a time with the editor's own text edit. One Undo step per label.
 */
export async function convertPageLabels(to: LabelKind) {
  const sheet = store.get().sheet;
  if (!isSheet(sheet) || busy) {
    return;
  }
  busy = true;
  applying = true;
  store.set({mode: 'idle'});
  await PluginManager.closePluginView();
  try {
    const r = await convertLabels(sheet.path, sheet.page, sheet.width, to);
    if (!r.labels) {
      await showMessage('There are no ToScale labels on this page.');
    } else if (r.failed) {
      await showMessage(`${r.failed} of the labels couldn't be rewritten. Undo reverses the others.`);
    }
  } catch (e) {
    log('page.convert.throw', errorText(e));
    await showMessage('Something went wrong; some labels may have changed. Undo reverses them.');
  } finally {
    applying = false;
    if (store.get().mode !== 'message') {
      finish();
    }
  }
}

export async function closeSettings() {
  store.set({mode: 'idle'});
  await PluginManager.closePluginView();
}

// ---------- Draft mode (0.9.0) ----------

/**
 * The Plugins menu's Draft button (showType 1: the host has opened the view). Shows the bar at
 * once, then reads the page: its scale, its lines (for snapping and label spots) and the note's
 * pen, and gives the native view what it needs.
 */
export async function openDraft() {
  if (busy) {
    log('draft.busy');
    return;
  }
  busy = true;
  if (!getSettings().enabled) {
    // Its button is hidden while ToScale is off; this covers a host that still shows it.
    log('draft.off');
    store.set({mode: 'message', message: "ToScale is off, and Draft with it. Turn it on in ToScale's settings: Active, On.", draft: null, error: null});
    return;
  }
  store.set({mode: 'draft', draft: {view: null, lines: 0, circles: 0, trims: 0, failed: 0, labels: [], masks: [], tool: 'line', finalizing: false}, error: null});
  try {
    if (!(await ensurePermissions(true))) {
      store.set({mode: 'message', message: NO_PERMISSION, draft: null});
      return;
    }
    const path = ok(await PluginCommAPI.getCurrentFilePath());
    const page = ok(await PluginCommAPI.getCurrentPageNum());
    if (typeof path !== 'string' || typeof page !== 'number') {
      store.set({mode: 'message', message: 'Open a note page to draft on.', draft: null});
      return;
    }
    const size = ok(await PluginFileAPI.getPageSize(path, page)) || {};
    const width = size.width || 1404;
    const s = getSettings();
    const ps = await readPageScale(path, page);
    const scaleN = ps ? ps.scaleN : s.defaultScaleN;
    const d = await readDrawing(path, page, width);
    const pen = notePen(ok(await PluginCommAPI.getPenInfo()));
    const k = pxPerMm(width);
    if (store.get().mode !== 'draft') {
      return; // closed while the page was read
    }
    // A dashed line's dashes are separate lines in the note: joined, it snaps as one line. A door's
    // arc dots aren't snapped to, but where it shuts is.
    const undotted = dropDots(d.lines);
    const lines = joinDashes(undotted);
    const found = doors(d.lines);
    const leaves = new Set(found.map(x => x.leaf));
    const segs = lines.map(l => pageSeg(l, d, leaves, pen));
    draft = {
      path,
      page,
      scaleN,
      unit: s.unit,
      pinned: !!ps,
      pen,
      marks: [...d.marks],
      taken: d.texts.map(t => t.rect),
      drawn: [],
      segs,
      circles: d.circles,
      steps: [],
      failed: 0,
      version: 0,
      built: null,
      building: null,
    };
    const ends = found.flatMap(x => [x.shut.x, x.shut.y]);
    // Each line's ink width, to paint over where Trim cuts it and to draw again where a painted-over
    // label sat on it: 0 for dashes joined up, which aren't one of the page's lines.
    const segW = lines.map(l => {
      const i = d.lines.indexOf(l);
      return i < 0 ? 0 : Math.max(1, inkPx(d.lineEls[i].pen.width));
    });
    const segTrim = segs.map(x => (x ? 1 : 0));
    const circles = d.circles.flatMap(c => [c.c.x, c.c.y, c.r, Math.max(1, inkPx(c.pen.width))]);
    const view = {unit: s.unit, scaleN, pxPerMm: k, step: draftStep(s.unit, scaleN, k), segs: segsOf(lines), segW, segTrim, ends, circles, inkWidth: Math.max(2, inkPx(pen.width))};
    const bar = store.get().draft;
    store.set({draft: {view, lines: 0, circles: 0, trims: 0, failed: 0, labels: [], masks: [], tool: bar ? bar.tool : 'line', finalizing: false}});
    log('draft.open', {
      page,
      scaleN,
      pinned: !!ps,
      unit: s.unit,
      step: view.step,
      lines: d.lines.length,
      dots: d.lines.length - undotted.length,
      doors: found.map(x => x.shut),
      joined: lines.length,
      trimmable: segs.filter(x => x).length,
      circles: d.circles.map(c => ({c: c.c, r: c.r, w: c.pen.width})),
      pen,
      labels: s.draftLabels,
    });
  } catch (e) {
    log('draft.open.throw', errorText(e));
    store.set({mode: 'message', message: 'Something went wrong opening Draft. Nothing was changed.', draft: null});
  }
}

/**
 * A page line Trim can cut: the line, its element's number and pen, and its label (a ToScale label
 * matched to it), if it has one.
 */
type PageSeg = {seg: Seg; num: number; pen: Pen; label: PageText | null};

/**
 * Line `l` of the lines Draft's view gets, as Trim sees it: null for a dashed line's dashes joined
 * up (not one of the page's lines) or a door's leaf. A pen that doesn't read back whole is the
 * note's pen now.
 */
function pageSeg(l: Seg, d: PageDrawing, leaves: Set<Seg>, penNow: Pen): PageSeg | null {
  const i = d.lines.indexOf(l);
  if (i < 0 || leaves.has(l)) {
    return null;
  }
  const el = d.lineEls[i];
  const q: any = el && el.pen;
  const whole = !!q && typeof q.type === 'number' && typeof q.width === 'number' && q.width > 0 && typeof q.color === 'number';
  return {
    seg: l,
    num: el ? el.num : -1,
    pen: whole ? {type: q.type, width: q.width, color: q.color} : penNow,
    label: d.texts.find(t => t.label && t.line === l) || null,
  };
}

/**
 * One step, as DraftView's: a line drawn, or a trim. The lines it added to the session and took out
 * of it, and the page line it first cut (an index into DraftSession.segs), or -1.
 */
type DraftStep = {id: number; added: DraftLine[]; removed: DraftLine[]; cutPage: number};

/**
 * One drawn line, kept until Done writes it; or a circle (a and b its centre, `value` its diameter).
 */
type DraftLine = {
  /** DraftView's id for it, which its undo names. */
  id: number;
  a: Point;
  b: Point;
  value: number;
  tool: DraftTool;
  /**
   * What goes into the note: a solid line in the note's pen, a dashed line's dashes, a door's leaf at
   * half width and its arc's dots, in the dash pen, or a circle.
   */
  ink: Ink[];
  label: string | null;
  /** Where its label goes. */
  box: LabelBox | null;
  /** What it added to the session's marks. */
  marks: Seg[];
  /** A piece Trim left of the page's line `page` (an index into DraftSession.segs), or -1. */
  page: number;
};

/**
 * Draft keeps its labels this far from other text boxes. A lasso catches a box it only touches, even
 * 2 px off (seen on the Nomad), so a later lift of one label (Set length's) would catch its neighbour.
 */
const LABEL_GAP_PX = 8;

const grow = (r: Rect, d: number): Rect => ({left: r.left - d, top: r.top - d, right: r.right + d, bottom: r.bottom + d});

/** A pause that doesn't rely on JS timers (the native wait), for polling the note. */
const waitMs = (ms: number): Promise<void> => (Wait ? Wait.wait(ms) : new Promise(r => setTimeout(r, ms)));

/**
 * A line DraftView finished (index.js listens for it). Nothing goes into the note yet: the line stays
 * in Draft's view, and its label, placed now from what has been drawn so far, is drawn there too
 * (`labels`). Done writes the session (writeSession), so Draft's Undo never has to delete from the
 * note, which a plugin can't rely on (sticker.ts). The session's sticker is rebuilt meanwhile.
 */
export function onDraftLine(e: any) {
  const s = draft;
  if (!s || !e) {
    return;
  }
  const a = {x: Number(e.x0), y: Number(e.y0)};
  const b = {x: Number(e.x1), y: Number(e.y1)};
  const value = Number(e.value);
  const dashes = e.dashed ? dashSegs(e.dashes) : null;
  // A door: the line is its leaf, a solid line at half width; its arc's dots are drawn like dashes.
  const dots = e.door ? dashSegs(e.dots) : null;
  const tool: DraftTool = dots ? 'door' : dashes ? 'dashed' : 'line';
  const pen = dots ? leafPen(s.pen) : s.pen;
  const dotPen = dashPen(s.pen);
  const ink: Ink[] = dashes ? dashes.map(seg => ({seg, pen: dotPen})) : [{seg: {start: a, end: b}, pen}, ...(dots || []).map(seg => ({seg, pen: dotPen}))];
  // The whole line, a dashed one's gaps too, and a door's arc keep later labels off them.
  const marks: Seg[] = [{start: a, end: b, w: dashes ? DASH_INK_PX : inkPx(pen.width)}, ...(dots || []).map(d => ({...d, w: DASH_INK_PX}))];
  s.marks.push(...marks);
  const L: DraftLine = {id: Number(e.id), a, b, value, tool, ink, label: null, box: null, marks, page: -1};
  if (getSettings().draftLabels && value > 0) {
    labelLine(s, L);
  }
  s.drawn.push(L);
  s.steps.push({id: L.id, added: [L], removed: [], cutPage: -1});
  s.version++;
  showSession(s);
  buildSticker(s);
  log('draft.line', {
    id: L.id,
    a,
    b,
    value,
    tool,
    ink: ink.length,
    label: L.label,
    snaps: {start: e.startSnapped, end: e.endSnapped, startOnLine: e.startOnLine, endOnLine: e.endOnLine, aligned: e.aligned, angle: e.angleSnapped, length: e.lengthSnapped},
    moves: e.moves,
    ms: e.ms,
    error: dashes && !dashes.length ? 'no dashes' : undefined,
  });
}

/**
 * Gives a line its label: where Set would put it, clear of the page's ink and labels and of what
 * Draft has added. A circle's ("Ø3ft") goes by the line across its top.
 */
function labelLine(s: DraftSession, L: DraftLine) {
  const text = labelText(L.value, s.unit === 'mm' ? 'mm' : 'ftin');
  const c = L.ink.length === 1 ? L.ink[0].circle : undefined;
  L.label = c ? `Ø${text}` : text;
  const along: Seg = c ? {start: {x: c.c.x - c.r, y: c.c.y - c.r}, end: {x: c.c.x + c.r, y: c.c.y - c.r}} : {start: L.a, end: L.b};
  const spot = spotFor(along, L.label, clearOf(s.marks, s.taken.map(r => grow(r, LABEL_GAP_PX))), s.marks);
  s.taken.push(spot.box.rect);
  L.box = spot.box;
}

function untake(s: DraftSession, r: Rect) {
  const i = s.taken.indexOf(r);
  if (i >= 0) {
    s.taken.splice(i, 1);
  }
}

/** Takes a line out of the session: its label spot and marks are free again. */
function forget(s: DraftSession, L: DraftLine) {
  const i = s.drawn.indexOf(L);
  if (i >= 0) {
    s.drawn.splice(i, 1);
  }
  s.marks = s.marks.filter(m => !L.marks.includes(m));
  if (L.box) {
    untake(s, L.box.rect);
  }
}

/** Puts a line taken out back, label spot and marks too. */
function restore(s: DraftSession, L: DraftLine) {
  s.drawn.push(L);
  s.marks.push(...L.marks);
  if (L.box) {
    s.taken.push(L.box.rect);
  }
}

/**
 * A trim DraftView made (index.js listens for "ToScaleDraftTrim"): it took part out of a line, one
 * of this session (`target`, its id) or the page's line `page` (target -1: cut for the first time),
 * and left `pieces`, each with its id, ends and length. The view shows it already. Here the line is
 * forgotten as an undo forgets it, and the pieces join the session like lines drawn: in the cut
 * line's pen, dashed if it was, labelled if it was. Nothing goes into the note until Done; a page
 * line's old label is painted over (`masks`) until then. Draft's Undo takes the trim back.
 */
export function onDraftTrim(e: any) {
  const s = draft;
  if (!s || !e) {
    return;
  }
  const id = Number(e.id);
  const target = Number(e.target);
  const page = Number(e.page);
  const old = target >= 0 ? s.drawn.find(L => L.id === target) : undefined;
  const ps = page >= 0 ? s.segs[page] : null;
  if ((target >= 0 && !old) || (page >= 0 && !ps)) {
    log('draft.trim.unknown', {id, target, page});
    return;
  }
  if (old) {
    forget(s, old);
  }
  if (target < 0 && ps && ps.label) {
    // Done rewrites the page line's label for its longest piece: until then its spot is free.
    untake(s, ps.label.rect);
  }
  const labelled = old ? !!old.label : !!(ps && ps.label);
  const dashed = !!e.dashed;
  const pen = ps ? ps.pen : old && old.ink.length ? old.ink[0].pen : s.pen;
  const dotPen = dashPen(s.pen);
  const raw: any[] = Array.isArray(e.pieces) ? e.pieces : [];
  const added = raw.map(q => {
    const a = {x: Number(q.x0), y: Number(q.y0)};
    const b = {x: Number(q.x1), y: Number(q.y1)};
    const value = Number(q.value);
    const dashes = dashed ? dashSegs(q.dashes) : null;
    const ink: Ink[] = dashes ? dashes.map(seg => ({seg, pen: dotPen})) : [{seg: {start: a, end: b}, pen}];
    // A page line's own marks (read when Draft opened) keep labels off it still.
    const marks: Seg[] = page >= 0 ? [] : [{start: a, end: b, w: dashes ? DASH_INK_PX : inkPx(pen.width)}];
    s.marks.push(...marks);
    const L: DraftLine = {id: Number(q.id), a, b, value, tool: dashed ? 'dashed' : 'line', ink, label: null, box: null, marks, page};
    if (labelled && value > 0) {
      labelLine(s, L);
    }
    return L;
  });
  s.drawn.push(...added);
  s.steps.push({id, added, removed: old ? [old] : [], cutPage: target < 0 ? page : -1});
  s.version++;
  showSession(s);
  buildSticker(s);
  log('draft.trim', {id, target, page, pieces: added.map(L => ({id: L.id, a: L.a, b: L.b, value: L.value, label: L.label})), cut: e.cut, ms: e.ms});
}

/** A circle as 24 straight stretches round it, `w` px wide: marks to keep labels off it. */
function circleMarks(c: Point, r: number, w: number): Seg[] {
  const at = (i: number) => ({x: c.x + r * Math.cos((i / 24) * 2 * Math.PI), y: c.y + r * Math.sin((i / 24) * 2 * Math.PI)});
  return Array.from({length: 24}, (_, i) => ({start: at(i), end: at(i + 1), w}));
}

/**
 * A shape or an offset DraftView drew (index.js listens for "ToScaleDraftShape"): a rectangle's or
 * a polygon's sides, a circle, or Offset's copy of a line or circle (`target`, a session line's id,
 * or the page's line `page` or circle `pageCircle`). The view shows it already, as one step for its
 * Undo. Here its lines and circles join the session like lines drawn, as one step too: a shape in
 * the note's pen, a copy in its source's (dashed if that is). The sides the view flags get labels if
 * Labels is on (a rectangle's top and left, one side of a polygon, an offset line), and so does a
 * circle ("Ø3ft").
 */
export function onDraftShape(e: any) {
  const s = draft;
  if (!s || !e) {
    return;
  }
  const id = Number(e.id);
  const kind = toolNamed(e.kind);
  const target = Number(e.target);
  const page = Number(e.page);
  const pageCircle = Number(e.pageCircle);
  const old = target >= 0 ? s.drawn.find(L => L.id === target) : undefined;
  const ps = page >= 0 ? s.segs[page] : null;
  const pc = pageCircle >= 0 ? s.circles[pageCircle] : undefined;
  const pen: Pen =
    kind !== 'offset' ? s.pen : old && old.ink.length ? old.ink[0].pen : ps ? ps.pen : pc && pc.pen.width > 0 ? {type: pc.pen.type, width: pc.pen.width, color: pc.pen.color} : s.pen;
  const dotPen = dashPen(s.pen);
  const labels = getSettings().draftLabels;
  const added: DraftLine[] = [];
  for (const q of Array.isArray(e.lines) ? e.lines : []) {
    const a = {x: Number(q.x0), y: Number(q.y0)};
    const b = {x: Number(q.x1), y: Number(q.y1)};
    const value = Number(q.value);
    const dashes = Array.isArray(q.dashes) ? dashSegs(q.dashes) : null;
    const ink: Ink[] = dashes ? dashes.map(seg => ({seg, pen: dotPen})) : [{seg: {start: a, end: b}, pen}];
    const marks: Seg[] = [{start: a, end: b, w: dashes ? DASH_INK_PX : inkPx(pen.width)}];
    s.marks.push(...marks);
    const L: DraftLine = {id: Number(q.id), a, b, value, tool: dashes ? 'dashed' : kind, ink, label: null, box: null, marks, page: -1};
    added.push(L);
  }
  for (const q of Array.isArray(e.circles) ? e.circles : []) {
    const c = {x: Number(q.cx), y: Number(q.cy)};
    const r = Number(q.r);
    const marks = circleMarks(c, r, inkPx(pen.width));
    s.marks.push(...marks);
    added.push({id: Number(q.id), a: c, b: c, value: Number(q.value), tool: kind, ink: [{seg: {start: c, end: c}, pen, circle: {c, r}}], label: null, box: null, marks, page: -1});
  }
  if (!added.length) {
    log('draft.shape.empty', {id, kind});
    return;
  }
  // Labels after all the shape's ink is in the marks, so none sits on another side.
  const raw: any[] = Array.isArray(e.lines) ? e.lines : [];
  const flagged = added.map((L, i) => (i < raw.length ? !!raw[i].label : true));
  if (kind === 'polygon') {
    // Every side is as long: the label goes by the lowest side with room right beside it, else by
    // the side the view picked (the lowest).
    const unit = s.unit === 'mm' ? 'mm' : 'ftin';
    const isClear = clearOf(s.marks, s.taken.map(r => grow(r, LABEL_GAP_PX)));
    const lowFirst = added.filter(L => !L.ink[0].circle).sort((p, q) => q.a.y + q.b.y - (p.a.y + p.b.y));
    const roomy = lowFirst.find(L => placeLabelClear(L.a, L.b, labelText(L.value, unit), isClear).clear);
    if (roomy) {
      added.forEach((L, i) => (flagged[i] = L === roomy));
    }
  }
  added.forEach((L, i) => {
    if (labels && flagged[i] && L.value > 0) {
      labelLine(s, L);
    }
  });
  s.drawn.push(...added);
  s.steps.push({id, added, removed: [], cutPage: -1});
  s.version++;
  showSession(s);
  buildSticker(s);
  log('draft.shape', {
    id,
    kind,
    lines: added.filter(L => !L.ink[0].circle).map(L => ({id: L.id, a: L.a, b: L.b, value: L.value, label: L.label})),
    circles: added.filter(L => L.ink[0].circle).map(L => ({id: L.id, c: L.a, r: L.ink[0].circle?.r, value: L.value, label: L.label})),
    source: kind === 'offset' ? {target, page, pageCircle, offset: e.offset} : undefined,
    moves: e.moves,
    ms: e.ms,
  });
}

/** The bar's sides button, beside the Polygon tool: the next side count. Kept in the settings. */
export function cycleDraftSides() {
  updateSettings(x => ({...x, draftSides: nextSides(x.draftSides)}));
}

/**
 * Draft's Undo (index.js listens for DraftView's "ToScaleDraftUndo"): the view has taken its last
 * step back already, a line drawn (and its label) or a trim. None of it is in the note, so here too
 * it is only taken back: what it added is forgotten, and what it took out comes back.
 */
export function onDraftUndo(e: any) {
  const s = draft;
  const step = s ? s.steps[s.steps.length - 1] : undefined;
  if (!s || !e || !step || step.id !== Number(e.id)) {
    log('draft.undo.unknown', {id: e && e.id, session: !!s, last: step && step.id});
    return;
  }
  s.steps.pop();
  step.added.forEach(L => forget(s, L));
  step.removed.forEach(L => restore(s, L));
  const ps = step.cutPage >= 0 ? s.segs[step.cutPage] : null;
  if (ps && ps.label) {
    s.taken.push(ps.label.rect);
  }
  s.version++;
  showSession(s);
  buildSticker(s);
  log('draft.undo', {id: step.id, added: step.added.map(L => L.id), restored: step.removed.map(L => L.id), cutPage: step.cutPage, left: s.drawn.length});
}

/** The page lines Trim has cut (indices into DraftSession.segs). */
const cutPages = (s: DraftSession): number[] => [...new Set(s.steps.map(x => x.cutPage).filter(n => n >= 0))];

/**
 * For each page line Trim cut, the piece the line itself becomes at Done: its longest. Done moves
 * the line's ends to it and rewrites its label (moveLine), as a plugin can't reliably delete the old
 * line (sticker.ts); the other pieces go in as new lines.
 */
function keepers(s: DraftSession): Map<number, DraftLine> {
  const out = new Map<number, DraftLine>();
  for (const L of s.drawn) {
    if (L.page >= 0) {
      const k = out.get(L.page);
      if (!k || distance(L.a, L.b) > distance(k.a, k.b)) {
        out.set(L.page, L);
      }
    }
  }
  return out;
}

/** The bar's counts, and the labels Draft's view draws. */
function showSession(s: DraftSession) {
  const bar = store.get().draft;
  if (bar && store.get().mode === 'draft') {
    const labels: DraftLabel[] = s.drawn.flatMap(L => (L.label && L.box ? [{id: L.id, text: L.label, ...L.box.rect, align: L.box.align}] : []));
    // The old labels of page lines Trim cut, painted over until Done rewrites them.
    const masks: DraftLabel[] = cutPages(s).flatMap(n => {
      const t = s.segs[n] && (s.segs[n] as PageSeg).label;
      return t ? [{id: -1, text: t.text, ...t.rect, align: t.align}] : [];
    });
    const trims = s.steps.filter(x => x.removed.length || x.cutPage >= 0).length;
    const circles = s.drawn.filter(L => L.ink.length === 1 && L.ink[0].circle).length;
    store.set({draft: {...bar, lines: s.drawn.filter(L => L.page < 0).length - circles, circles, trims, failed: s.failed, labels, masks}});
  }
}

/**
 * The session's lines the sticker holds: all but the pieces page lines become (keepers), and any of
 * page lines `skip` (whose move failed at Done).
 */
function stickerLines(s: DraftSession, skip: Set<number> = new Set()): DraftLine[] {
  const keep = new Set(keepers(s).values());
  return s.drawn.filter(L => !keep.has(L) && !skip.has(L.page));
}

/** The sticker's ink: stickerLines' lines, dashes and dots. */
const sessionInk = (s: DraftSession, skip?: Set<number>): Ink[] => stickerLines(s, skip).flatMap(L => L.ink);

/**
 * Builds the session's sticker from every line so far, in the background (StickerModule's own
 * thread; the note app takes about 70 ms an element), so Done only has to place it. One build at a
 * time: lines drawn or undone during a build get the next one. Nothing touches the page.
 */
function buildSticker(s: DraftSession) {
  const stale = () => sessionInk(s).length > 0 && (!s.built || s.built.version !== s.version);
  // Nothing to build returns here: the body below would finish before its first await, clearing
  // s.building before it was set, and the settled promise left in it would block every later build.
  if (s.building || !stale()) {
    return;
  }
  s.building = (async () => {
    try {
      while (stale()) {
        const version = s.version;
        const made = await makeSticker(sessionInk(s), s.page);
        s.built = {version, path: made.path, info: made.info};
        log('draft.sticker.built', {lines: s.drawn.length, ...made.info});
        if (!made.path) {
          break; // Done tries once more, then writes the lines one by one
        }
      }
    } catch (err) {
      log('draft.sticker.throw', errorText(err));
    } finally {
      s.building = null;
    }
  })();
}

/**
 * Done, for a page line Trim cut: its ends move to K, its longest piece (selectLine, setLinePoints:
 * an editor edit, so one note Undo puts it back), and its label, if it has one, is rewritten for K
 * where K's label was placed. The line is lassoed by the number it had when Draft opened (selectLine
 * takes it only if that is all its lasso holds), else found by its ends (findLine, a page read). False
 * if it can't be found or changed: then it stays as it was, and none of its pieces is written. A label
 * that can't be rewritten counts as failed on its own.
 */
async function moveLine(s: DraftSession, ps: PageSeg, K: DraftLine): Promise<boolean> {
  const was: PageLine = {num: ps.num, start: ps.seg.start, end: ps.seg.end, path: s.path, page: s.page, pageWidth: 1404, pageHeight: 1872};
  let line: PageLine | null = ps.num >= 0 ? was : null;
  let g = line ? await selectLine(line) : null;
  if (!g) {
    line = await findLine(s.path, s.page, ps.seg.start, ps.seg.end);
    g = line ? await selectLine(line) : null;
  }
  const done = !!g && (await setLinePoints(g, K.a, K.b));
  let label: boolean | undefined;
  if (done && ps.label && K.label && K.box) {
    label = await rewriteLabel({num: -1, text: ps.label.text, rect: ps.label.rect}, K.label, K.box, s.marks);
    if (!label) {
      s.failed++;
    }
  }
  log('draft.move', {num: line && line.num, from: ps.seg, to: {a: K.a, b: K.b}, selected: !!g, done, label});
  return done;
}

/**
 * At Done: the session into the note. First the page lines Trim cut, while the page is as Draft read
 * it: each moved to its longest piece (moveLine). Then the page's scale note if it has none; each
 * label (an Undo step each); then every other line as one sticker (sticker.ts: one lasso flash, one
 * Undo step), the one built meanwhile if it is of the session as it ended (after waiting for a build
 * still running), else built now. The sticker goes last: labels inserted straight after it upset the
 * note's Undo (on the Nomad one Undo took the sticker and the last label together, 2026-12-05). So
 * the note's Undo takes back all the new lines first, then the labels, then the scale note, then the
 * trims. A write per line, dash and dot if the sticker can't be made, or wasn't left on the page.
 * Nothing if the page changed: the note would put it all on the page in front. What fails is counted
 * in s.failed.
 */
async function writeSession(s: DraftSession) {
  const t = Date.now();
  if (s.building) {
    await s.building;
  }
  const lines = s.drawn;
  if (!lines.length) {
    return;
  }
  const keep = keepers(s);
  const info: any = {lines: lines.length, trimmed: keep.size, waitMs: Date.now() - t};
  try {
    const page = ok(await PluginCommAPI.getCurrentPageNum());
    if (page !== s.page) {
      info.pageNow = page;
      s.failed += lines.length + lines.filter(L => L.label && L.box).length;
      return;
    }
    // Page lines whose move failed: none of their pieces goes in.
    const skip = new Set<number>();
    if (keep.size) {
      const t0 = Date.now();
      for (const [n, K] of keep) {
        if (!(await moveLine(s, s.segs[n] as PageSeg, K))) {
          skip.add(n);
          s.failed++;
        }
      }
      info.moved = keep.size - skip.size;
      info.moveMs = Date.now() - t0;
    }
    if (!s.pinned) {
      info.noted = await insertScaleNote(s.scaleN);
      if (!info.noted) {
        s.failed++;
      }
    }
    const inkLines = stickerLines(s, skip);
    const labelled = inkLines.filter(L => L.label && L.box);
    info.labels = labelled.length;
    const t1 = Date.now();
    for (const L of labelled) {
      if (!(await insertLabel(L.label as string, L.box as LabelBox))) {
        s.failed++;
      }
    }
    info.labelMs = Date.now() - t1;
    const ink = inkLines.flatMap(L => L.ink);
    if (ink.length) {
      const prebuilt = !skip.size && s.built && s.built.version === s.version && s.built.path ? {path: s.built.path, info: s.built.info} : null;
      info.prebuilt = !!prebuilt;
      const made = prebuilt || (await makeSticker(ink, s.page));
      Object.assign(info, made.info);
      info.result = made.path ? await placeSticker(made.path, inkPoints(ink), waitMs, info) : 'none';
      if (info.result === 'none') {
        // Line by line; after a refusal the rest of that line is skipped, and it counts as failed.
        info.written = 0;
        for (const L of inkLines) {
          for (const item of L.ink) {
            const r: any = await PluginCommAPI.insertGeometry(inkGeometry(item));
            if (!ok(r)) {
              info.refused = r && r.error;
              s.failed++;
              break;
            }
            info.written++;
          }
        }
      } else if (info.result === 'lost') {
        s.failed += inkLines.length;
      }
    }
  } catch (err) {
    info.throw = errorText(err);
    s.failed = Math.max(s.failed, 1);
  } finally {
    info.failed = s.failed;
    info.ms = Date.now() - t;
    log('draft.write', info);
  }
}

/**
 * A tool picked in the toolbar. The native view switched to it already (it takes the toolbar's
 * taps) and says with each line whether it is dashed; this keeps it for the log. Each Draft
 * session starts with Line.
 */
export function setDraftTool(tool: DraftTool) {
  const bar = store.get().draft;
  if (!bar || store.get().mode !== 'draft' || bar.tool === tool) {
    return;
  }
  store.set({draft: {...bar, tool}});
  log('draft.tool', {tool});
}

/** The bar's Labels chip: a label beside each line drawn from now on, or none. Kept in the settings. */
export function toggleDraftLabels() {
  updateSettings(x => ({...x, draftLabels: !x.draftLabels}));
}

/** How long "Finalizing" and the view's lock get to reach the screen before Done's writes start. */
const FINALIZING_SHOW_MS = 100;

/**
 * The bar's Done: says "Finalizing" and locks the view at once, then writes the session into the
 * note (writeSession), then closes the view.
 */
export async function closeDraft() {
  const bar = store.get().draft;
  if (applying || (bar && bar.finalizing)) {
    return;
  }
  if (bar) {
    store.set({draft: {...bar, finalizing: true}});
    await waitMs(FINALIZING_SHOW_MS);
  }
  await endDraft(true);
}

async function endDraft(closeView: boolean) {
  const s = draft;
  applying = true;
  draft = null; // lines drawn from here on are dropped: the session is over
  try {
    if (s) {
      await writeSession(s);
      log('draft.end', {page: s.page, lines: s.drawn.length, failed: s.failed});
    }
    store.set({mode: 'idle'});
    if (closeView) {
      await PluginManager.closePluginView();
    }
    if (s && s.failed) {
      await showMessage(`${s.failed === 1 ? 'One line or label' : `${s.failed} lines or labels`} couldn't be written into the note.`);
    }
  } catch (e) {
    log('draft.end.throw', errorText(e));
  } finally {
    applying = false;
    if (store.get().mode !== 'message') {
      finish();
    }
  }
}
