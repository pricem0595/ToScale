/**
 * The prompt flow: a snapped line → wait for the real pen lift → prompt → resize or leave it.
 *
 * event_pen_up fires when hold-to-snap is recognised, while the user is still adjusting the line
 * (P2), so it only records the line's numInPage. The motion listener's pen lift (action 1,
 * toolType 2) then triggers the read. If pen-up arrives after the lift (it may for the line tool),
 * the read starts at once. The motion listener sees every touch system-wide, so onMotion returns
 * immediately for anything else.
 */
import {PluginCommAPI, PluginFileAPI, PluginManager} from 'sn-plugin-lib';
import {Pen, draftGeometry, draftStep, endsOf, notePen} from './draft';
import {MIN_LINE_PX, Unit, cardSide, insidePage, lengthToPx, pxPerMm, resizeLine} from './geometry';
import {Entry, entryText, entryValue} from './keypad';
import {awaitLine, readLine, selectLine, setLineEnd, isStraightLine} from './lineOps';
import {errorText, log} from './log';
import {convertLabels, findLineLabel, insertLabel, readDrawing, resizeKeepingText, rewriteLabel} from './labelOps';
import {LabelKind, entryKind, labelText} from './labels';
import type {Rect} from './pageLayout';
import {insertScaleNote, readPageScale, rewriteScaleNote} from './pageScale';
import {NO_PERMISSION, permissionGate} from './permissions';
import {SCALE_PRESETS, scaleText} from './settings';
import {Drawing, ScaleCheck, Seg, checkScale, checkScales, clearOf, findSeg, inkPx, planAt, spotFor, stuckText} from './rescale';
import {getSettings, updateSettings} from './settingsStore';
import {isSheet, store} from './store';

const SCREEN_HEIGHT = 1872;
const PEN = 2;
const ACTION_DOWN = 0;
const ACTION_UP = 1;

let penDown = false;
let downY: number | null = null;
let liftY: number | null = null;
let pending: number | null = null;
/** A prompt is open or a resize is running; new lines are ignored until it ends. */
let busy = false;
/** Set while Enter is being applied, so the view closing doesn't count as a cancel. */
let applying = false;
/** Checks ToScale's file permissions; with true, asks for missing ones (permissions.ts). */
const ensurePermissions = permissionGate(PluginManager, log);
/** The open page's drawing as the settings card read it, to check a custom scale against. */
let sheetDrawing: {path: string; page: number; d: Drawing} | null = null;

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

export function onPenUp(msg: unknown) {
  if (busy || !getSettings().autoPrompt || !Array.isArray(msg)) {
    return;
  }
  const line = msg.find(isStraightLine);
  if (!line) {
    return;
  }
  pending = line.numInPage;
  if (!penDown) {
    startPrompt();
  }
}

export function onMotion(ev: any) {
  if (!ev || ev.toolType !== PEN || (ev.action !== ACTION_DOWN && ev.action !== ACTION_UP)) {
    return;
  }
  if (ev.action === ACTION_DOWN) {
    penDown = true;
    downY = ev.y;
    liftY = null;
    return;
  }
  penDown = false;
  liftY = ev.y;
  if (pending !== null && !busy) {
    startPrompt();
  }
}

/** Plugin view lifecycle: state 3 means the view closed. Unless Set is running, that's a cancel. */
export function onLife(msg: any) {
  if (!msg || msg.state !== 3 || applying) {
    return;
  }
  if (draft) {
    // The view closed under Draft mode (not through Done): keep what was drawn, write what waited.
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

function startPrompt() {
  const num = pending as number;
  pending = null;
  busy = true;
  // Without FILE:READ the line can't be read. Only check: a request made with no view open shows
  // no dialog and waits (0.7.8), so the settings button is where ToScale asks.
  ensurePermissions(false)
    .then(allowed => (allowed ? prompt(num) : false))
    .then(shown => {
      if (!shown) {
        finish();
      }
    })
    .catch(e => {
      log('prompt.throw', errorText(e));
      finish();
    });
}

/**
 * Read the line and show the keypad card for it. `viewOpen`: the host has already opened the view
 * (the lasso button, showType 1), so it isn't opened again. Returns false if the card isn't shown.
 */
async function prompt(num: number, viewOpen = false): Promise<boolean> {
  const line = await readLine(num);
  if (!line) {
    return false;
  }
  // Card placement uses the pen's screen positions, which stay right when the page is zoomed.
  // Fall back to the line's page coordinates if a motion event was missed (and for the lasso).
  const top = downY ?? Math.min(line.start.y, line.end.y);
  const bottom = liftY ?? Math.max(line.start.y, line.end.y);
  // The page's scale is its scale note. A page without one uses the default, which the first Set
  // pins by adding the note (Matt, 2026-12-02: the default is the scale for new pages).
  const s = getSettings();
  const ps = await readPageScale(line.path, line.page);
  store.set({
    mode: 'prompt',
    promptId: store.get().promptId + 1,
    line,
    unit: s.unit,
    scaleN: ps ? ps.scaleN : s.defaultScaleN,
    pinned: !!ps,
    side: cardSide(top, bottom, SCREEN_HEIGHT),
    error: null,
  });
  const shown = viewOpen || (await PluginManager.showPluginView());
  log('prompt.show', {num, shown, viewOpen, side: store.get().side});
  return !!shown;
}

const REASONS: Record<string, string> = {
  empty: 'Type a length',
  invalid: 'Not a length',
  zero: 'The length must be more than 0',
};

/** Set on the keypad. Problems with the input keep the card open with a message. */
export async function submit(entry: Entry) {
  const {line, unit, scaleN, pinned} = store.get();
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
  const preview = resizeLine(line.start, line.end, px);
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
    // pixel, and mixing the two would tilt a vertical or horizontal line.
    const end = resizeLine(g.points[0], g.points[1], px);
    if (!end || !insidePage(end, line.pageWidth, line.pageHeight)) {
      await PluginCommAPI.setLassoBoxState(2);
      await showMessage('Too long: the line would run off the page. Nothing was changed.');
      return;
    }
    // The label's spot avoids the page's other ink and labels (Matt, 2026-12-02): the line itself
    // as it will be, not as drawn, and not this line's old label, which is being replaced.
    const was = findSeg({start: fresh.start, end: fresh.end}, d.marks, 3);
    const marks = [...d.marks.filter((_, i) => i !== was), {start: g.points[0], end, w: inkPx(g.penWidth)}];
    const taken = d.texts.filter(t => !(old && Math.abs(t.rect.left - old.rect.left) <= 3 && Math.abs(t.rect.top - old.rect.top) <= 3)).map(t => t.rect);
    const spot = spotFor({start: g.points[0], end}, label, clearOf(marks, taken), marks);
    const box = spot.box;
    const done = await setLineEnd(g, end);
    log('submit', {text, label, value: parsed.value, unit, scaleN, px: Math.round(px * 10) / 10, end, side: box.side, clear: spot.clear, done});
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
      const reads = await awaitLine(fresh.path, fresh.page, g.points[0], end, 1);
      labelled = await rewriteLabel(old, label, box, marks);
      if (!labelled) {
        await awaitLine(fresh.path, fresh.page, g.points[0], end, 4);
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

/** Cancel, ✕, or a tap outside the card: leave the line as drawn. */
export async function cancel() {
  if (applying) {
    return;
  }
  finish();
  await PluginManager.closePluginView();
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
  pending = null;
  draft = null;
  store.set({mode: 'idle', line: null, error: null, draft: null});
  PluginCommAPI.clearElementCache();
}

const ok = (r: any) => (r && r.success ? r.result : undefined);

/**
 * The lasso toolbar's "Set length" button: the same card and Set as after drawing, for a
 * line that's already on the page. The lasso must hold exactly one straight line; anything else
 * gets a message. The button is registered with showType 1, so the host has already opened the
 * view and blocked the pen: the card or message replaces the empty view.
 */
export async function setLengthFromLasso() {
  if (busy) {
    log('lasso.busy');
    return;
  }
  busy = true;
  pending = null;
  downY = null;
  liftY = null;
  try {
    if (!(await ensurePermissions(true))) {
      store.set({mode: 'message', message: NO_PERMISSION});
      return;
    }
    const list: any[] = ok(await PluginCommAPI.getLassoElements()) || [];
    const lines = list.filter(isStraightLine).map(el => el.numInPage);
    log('lasso.setLength', {count: list.length, types: list.map(el => el && el.type), lines});
    list.forEach(el => el && el.uuid && PluginCommAPI.recycleElement(el.uuid));
    // End the user's lasso now, while the card is up: Set makes its own lasso on the line, and a
    // lasso made right after one ends can be dropped (0.4.1). Typing gives the close time to finish.
    const ended: any = await PluginCommAPI.setLassoBoxState(2);
    log('lasso.ended', {ok: !!ok(ended)});
    if (lines.length !== 1) {
      store.set({
        mode: 'message',
        message: lines.length === 0 ? 'Lasso a straight line, then tap Set length.' : 'Lasso just one straight line, then tap Set length.',
      });
      return;
    }
    if (!(await prompt(lines[0], true))) {
      store.set({mode: 'message', message: "Couldn't read the lassoed line. Nothing was changed."});
    }
  } catch (e) {
    log('lasso.setLength.throw', errorText(e));
    store.set({mode: 'message', message: 'Something went wrong. Nothing was changed.'});
  }
}

/**
 * ToScale's toolbar button (Plugins menu, inside a note). It's registered with showType 1, so the
 * host has already opened the view: show the settings at once (an empty view could not be
 * closed), then fill in the page.
 */
export async function openSettings() {
  sheetDrawing = null;
  store.set({mode: 'settings', sheet: 'loading', error: null});
  // The units and defaults work without permissions (the settings file is ToScale's own); the
  // page part needs them.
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
  const sheet = {
    path,
    page,
    width: size.width || 1404,
    scaleN: ps ? ps.scaleN : null,
    noteRect: ps ? ps.noteRect : null,
    checks: null,
    stuck: null,
  };
  store.set({sheet});
  log('settings.open', {path, page, scaleN: sheet.scaleN});
  // Then which scales the page can take (Matt, 2026-12-02: grey out only those it can't).
  const t = Date.now();
  try {
    const d = await readDrawing(path, page, sheet.width);
    const fromN = sheet.scaleN ?? getSettings().defaultScaleN;
    const checks = checkScales(d, fromN, SCALE_PRESETS, sheet.width);
    const stuck = stuckText(d);
    // For the log: labels tied to no line, and which labels find no clear spot at a crowded scale.
    const loose = d.texts.filter(x => x.label && !x.line).map(x => x.text);
    const crowdedBy: Record<number, string[]> = {};
    for (const n of SCALE_PRESETS) {
      if (checks[n] === 'crowded') {
        crowdedBy[n] = planAt(d, fromN / n, sheet.width).flatMap((p, i) => (p.clear ? [] : [d.texts[i].text]));
      }
    }
    const now = store.get().sheet;
    if (isSheet(now) && now.path === path && now.page === page) {
      sheetDrawing = {path, page, d};
      store.set({sheet: {...now, checks, stuck}});
    }
    const widths = [...new Set(d.marks.map(s => s.w))];
    log('settings.checks', {page, ink: d.ink, lines: d.lines.length, marks: d.marks.length, widths, texts: d.texts.length, loose, checks, crowdedBy, stuck, ms: Date.now() - t});
  } catch (e) {
    log('settings.checks.throw', errorText(e));
  }
}

/**
 * Change the open page's scale (settings > Scale for this page). Everything above the bottom bar
 * is resized by old N ÷ new N about its top-left corner with the note app's own lasso resize, but
 * text never changes size (Matt, 2026-12-02): each text box is lifted off first and put back at its
 * own size afterwards, labels beside their resized lines. Then the scale note is rewritten. Every
 * step is an editor edit, so Undo steps back through it. A page without a note is at the default
 * scale and gets one.
 */
export async function changePageScale(newN: number) {
  const sheet = store.get().sheet;
  if (!isSheet(sheet) || busy) {
    return;
  }
  const oldN = sheet.scaleN ?? getSettings().defaultScaleN;
  if (!sheet.checks || sheet.checks[newN] !== 'ok') {
    log('page.rescale', {page: sheet.page, oldN, newN, refused: sheet.checks ? sheet.checks[newN] : 'unchecked'});
    return;
  }
  if (sheet.scaleN === newN) {
    return;
  }
  busy = true;
  applying = true; // closing the view below must not count as a cancel (onLife)
  store.set({mode: 'idle'});
  await PluginManager.closePluginView();
  try {
    if (newN !== oldN) {
      // resizeKeepingText checks the page again first, and changes nothing if it can't take newN.
      const r = await resizeKeepingText(sheet.path, sheet.page, sheet.width, oldN, newN);
      const kept = r.back === r.texts ? '' : ' Some text could not be put back: Undo restores it.';
      if (r.result === 'lift') {
        const what = r.stuckOn ? `the text "${r.stuckOn}" off the drawing: a line touches it. Move one of them apart to change the scale` : 'the text off the drawing to resize it';
        await showMessage(`Couldn't lift ${what}. The scale is still ${scaleText(oldN)}.${kept}`);
        return;
      }
      if (r.result === 'nofit') {
        await showMessage(`At ${scaleText(newN)} the drawing would run off the page or under the toolbar. Nothing was changed.${kept}`);
        return;
      }
      if (r.result === 'tiny') {
        await showMessage(`At ${scaleText(newN)} a line would be too short to draw. Nothing was changed.`);
        return;
      }
      if (r.result === 'crowded') {
        await showMessage(`At ${scaleText(newN)} text would land on a line or another label. Nothing was changed.`);
        return;
      }
      if (r.result === 'stuck') {
        await showMessage('A line runs through some text, so the text can\'t be lifted off to resize the page. Nothing was changed.');
        return;
      }
      if (r.result === 'failed') {
        await showMessage(`The Nomad refused to resize the drawing. The scale is still ${scaleText(oldN)}.${kept}`);
        return;
      }
      if (r.result === 'unconfirmed') {
        await showMessage(`The drawing didn't change to the new size. The scale is still ${scaleText(oldN)}; Undo reverses anything that did change.`);
        return;
      }
      if (r.back !== r.texts) {
        await showMessage(`The drawing is now at ${scaleText(newN)}, but some text could not be put back. Undo restores it.`);
      }
    }
    const noted = sheet.noteRect ? await rewriteScaleNote(sheet.noteRect, newN) : await insertScaleNote(newN);
    // Read the note back: a call's own result has been wrong before (0.4.3).
    const now = await readPageScale(sheet.path, sheet.page);
    const shown = now ? now.scaleN : null;
    log('page.rescale', {page: sheet.page, oldN, newN, noted, shown});
    if (shown !== newN && store.get().mode !== 'message') {
      await showMessage(`The drawing is now at ${scaleText(newN)}, but the scale note couldn't be updated. Undo reverses the resize.`);
    }
  } catch (e) {
    log('page.rescale.throw', errorText(e));
    await showMessage('Something went wrong; the page may have changed. Undo reverses any change.');
  } finally {
    applying = false;
    if (store.get().mode !== 'message') {
      finish();
    }
  }
}

/** Why a custom scale was refused, short enough for the keypad card's one info line. */
const CUSTOM_REFUSED: Partial<Record<ScaleCheck, (s: string) => string>> = {
  nofit: s => `At ${s} it runs off the page`,
  tiny: s => `At ${s} a line gets too short`,
  crowded: s => `At ${s} text lands on a line`,
  stuck: () => 'A line runs through some text',
};

/**
 * Settings > Custom, for the open page: check 1:n against the drawing read when the card opened,
 * as the presets were, then change the page to it. Returns why it can't, or null when there is
 * nothing to do (the page is at 1:n already) or the change has started (the view closes).
 */
export function changePageScaleCustom(n: number): string | null {
  const sheet = store.get().sheet;
  const drawing = sheetDrawing;
  if (!isSheet(sheet) || !sheet.checks || !drawing || drawing.path !== sheet.path || drawing.page !== sheet.page) {
    return 'Still reading the page';
  }
  const fromN = sheet.scaleN ?? getSettings().defaultScaleN;
  const check = checkScale(drawing.d, fromN, n, sheet.width);
  log('settings.custom', {page: sheet.page, fromN, n, check});
  if (check === 'current') {
    return null;
  }
  if (check !== 'ok') {
    return (CUSTOM_REFUSED[check] ?? (s => `The page can't take ${s}`))(scaleText(n));
  }
  store.set({sheet: {...sheet, checks: {...sheet.checks, [n]: check}}});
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
    const view = {unit: s.unit, scaleN, pxPerMm: k, step: draftStep(s.unit, scaleN, k), ends: endsOf(d.lines), inkWidth: Math.max(2, inkPx(pen.width))};
    store.set({draft: {view, lines: 0, failed: 0}});
    log('draft.open', {page, scaleN, pinned: !!ps, unit: s.unit, step: view.step, ends: d.lines.length * 2, pen, labels: s.draftLabels});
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
    snaps: {start: e.startSnapped, end: e.endSnapped, aligned: e.aligned, angle: e.angleSnapped, length: e.lengthSnapped},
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
