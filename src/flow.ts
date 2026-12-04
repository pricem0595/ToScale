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
import {Pen, draftGeometry, draftStep, notePen, segsOf} from './draft';
import {Seg, clearOf, findSeg, inkPx, spotFor} from './drawing';
import {ANCHOR, anchorLines, fixedLines, lassoButtons, lengthPlan} from './fixed';
import {MIN_LINE_PX, Unit, cardSide, insidePage, lengthToPx, pxPerMm, resizeLine} from './geometry';
import {Entry, entryText, entryValue} from './keypad';
import {PageLine, awaitLine, isStraightLine, readLine, selectLine, setLinePoints} from './lineOps';
import {errorText, log} from './log';
import {convertLabels, findLineLabel, insertLabel, liftText, readDrawing, readLinesAndText, rewriteLabel} from './labelOps';
import {LabelKind, entryKind, labelText} from './labels';
import type {Rect} from './pageLayout';
import {insertScaleNote, pageIsEmpty, readPageScale, rewriteScaleNote} from './pageScale';
import {NO_PERMISSION, permissionGate} from './permissions';
import {scaleText} from './settings';
import {getSettings, updateSettings} from './settingsStore';
import {isSheet, store} from './store';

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
  /** The page has a scale note; if not, its first line writes one. */
  pinned: boolean;
  pen: Pen;
  /** The page's ink and text boxes when Draft opened, plus what Draft added since: for label spots. */
  marks: Seg[];
  taken: Rect[];
  /** Lines written, and lines, labels or notes that failed. */
  lines: number;
  failed: number;
  /** Lines are written one at a time, in the order drawn. */
  queue: Promise<void>;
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
    // The view closed under Draft mode (not through Done): keep what was drawn.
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
  store.set({mode: 'draft', draft: {view: null, lines: 0, failed: 0}, error: null});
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
    draft = {
      path,
      page,
      scaleN,
      unit: s.unit,
      pinned: !!ps,
      pen,
      marks: [...d.marks],
      taken: d.texts.map(t => t.rect),
      lines: 0,
      failed: 0,
      queue: Promise.resolve(),
    };
    const view = {unit: s.unit, scaleN, pxPerMm: k, step: draftStep(s.unit, scaleN, k), segs: segsOf(d.lines), inkWidth: Math.max(2, inkPx(pen.width))};
    store.set({draft: {view, lines: 0, failed: 0}});
    log('draft.open', {page, scaleN, pinned: !!ps, unit: s.unit, step: view.step, lines: d.lines.length, pen, labels: s.draftLabels});
  } catch (e) {
    log('draft.open.throw', errorText(e));
    store.set({mode: 'message', message: 'Something went wrong opening Draft. Nothing was changed.', draft: null});
  }
}

/** A line DraftView finished (index.js listens for it). Lines are written in the order drawn. */
export function onDraftLine(e: any) {
  const s = draft;
  if (!s || !e) {
    return;
  }
  s.queue = s.queue.then(() => writeDraftLine(s, e)).catch(err => log('draft.line.throw', errorText(err)));
}

/**
 * Write one line into the note while the view is open, and its label if Labels is on; one Undo step
 * each. The page's first line writes its scale note first, so Undo takes the lines back before it.
 */
async function writeDraftLine(s: DraftSession, e: any) {
  const a = {x: Number(e.x0), y: Number(e.y0)};
  const b = {x: Number(e.x1), y: Number(e.y1)};
  const value = Number(e.value);
  let noted: boolean | undefined;
  if (!s.pinned) {
    s.pinned = true;
    noted = await insertScaleNote(s.scaleN);
  }
  const t = Date.now();
  const r: any = await PluginCommAPI.insertGeometry(draftGeometry(a, b, s.pen));
  const done = !!ok(r);
  let label: string | null = null;
  let labelled: boolean | undefined;
  if (done) {
    s.lines++;
    s.marks.push({start: a, end: b, w: inkPx(s.pen.width)});
    if (getSettings().draftLabels && value > 0) {
      // Where Set would put it, clear of the page's ink and labels and of what Draft has added.
      label = labelText(value, s.unit === 'mm' ? 'mm' : 'ftin');
      const spot = spotFor({start: a, end: b}, label, clearOf(s.marks, s.taken), s.marks);
      s.taken.push(spot.box.rect);
      labelled = await insertLabel(label, spot.box);
    }
  }
  if (!done || labelled === false || noted === false) {
    s.failed++;
  }
  log('draft.line', {
    a,
    b,
    value,
    done,
    label,
    labelled,
    noted,
    snaps: {start: e.startSnapped, end: e.endSnapped, startOnLine: e.startOnLine, endOnLine: e.endOnLine, aligned: e.aligned, angle: e.angleSnapped, length: e.lengthSnapped},
    moves: e.moves,
    ms: e.ms,
    writeMs: Date.now() - t,
    error: done ? undefined : r && r.error,
  });
  const bar = store.get().draft;
  if (bar && store.get().mode === 'draft') {
    store.set({draft: {...bar, lines: s.lines, failed: s.failed}});
  }
}

/** The bar's Labels chip: a label beside each line drawn from now on, or none. Kept in the settings. */
export function toggleDraftLabels() {
  updateSettings(x => ({...x, draftLabels: !x.draftLabels}));
}

/** The bar's Done: finish writing the last lines, then close the view. */
export async function closeDraft() {
  if (applying) {
    return;
  }
  await endDraft(true);
}

async function endDraft(closeView: boolean) {
  const s = draft;
  applying = true;
  draft = null; // lines drawn from here on are dropped: the session is over
  try {
    if (s) {
      await s.queue;
      log('draft.end', {page: s.page, lines: s.lines, failed: s.failed});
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
