/**
 * ToScale's flows. Since 0.12.0 ToScale is Draft mode (Matt, 2026-12-06): its one button opens Draft,
 * which draws lines and shapes live and writes them into the note at Done. Draft's settings card
 * (its toolbar's gear, and by itself on a page with no scale note) holds the page's scale, the units
 * and Convert labels. Dim (0.13.0) resizes what a tapped label measures (dim.ts). Outside Draft
 * nothing of ToScale's runs: no pen listener, no lasso buttons.
 */
import {NativeModules} from 'react-native';
import {PluginCommAPI, PluginFileAPI, PluginManager} from 'sn-plugin-lib';
import {CircleChange, DimEdit, DimLine, DimWorld, LineChange, editCollapses, editFits, regularPolygon, resizeCircle, resizeLine, resizePolygon, segDistance} from './dim';
import {DASH_INK_PX, DraftTool, Pen, arcDots, dashLayout, dashPen, dashSegs, doors, draftStep, dropDots, joinDashes, leafPen, notePen, segsOf, toolNamed} from './draft';
import {PageText, Seg, clearOf, findSeg, inkHits, inkPx, matchLabels, spotFor} from './drawing';
import {Point, Unit, distance, fromMm, lengthToPx, pxPerMm, pxToLength, toMm} from './geometry';
import {Entry, entryText, entryValue} from './keypad';
import {PageLine, circlesNear, findLine, selectCircle, selectLine, setCircle, setLinePoints} from './lineOps';
import {errorText, log} from './log';
import {KnownLabel, PageCircle, PageDrawing, convertLabels, insertLabel, readDrawing, rewriteLabel, sameSpot} from './labelOps';
import {ExactLabel, LABEL_H, LabelBox, LabelKind, LabelSide, convertExact, entryKind, labelText, labelWidth, leaderSpots, parseLabel, placeLabelClear, refitLabel} from './labels';
import {AreaCircle, AreaSeg, AreaShape, areaKind, areaText, insideRing, labelPoints, shapeAt, tidyArea} from './area';
import {Pickable, Place, boxOf, mirrorIn, pickAt, pickInside, placeRect, shapeWithin, shiftBy, sideAfter, toggle, turnAbout, union} from './select';
import {Corner, cornerAt, endNear, extendEnd, makeCorner, tidyLength} from './modify';
import {BAR_TOP, TOOLBAR_LEFT} from './pageLayout';
import type {Rect} from './pageLayout';
import {insertScaleNote, pageIsEmpty, readPageScale, rewriteScaleNote} from './pageScale';
import {NO_PERMISSION, permissionGate} from './permissions';
import {nextSides} from './settings';
import {getSettings, loadSettings, updateSettings} from './settingsStore';
import {CONVERTING, DraftLabel, DraftState, NO_SELECTION, ScaleLock, SelectCommand, Selection, store} from './store';
import {Ink, inkGeometry, inkPoints, makeSticker, placeSticker} from './sticker';

/**
 * Plugins menu > ToScale (registered in index.js), which opens Draft: the Draft button's id since
 * 0.9.0, renamed ToScale in 0.12.0.
 */
export const DRAFT_BUTTON = 30;

/** Draft is opening or open, or a message is up; another tap on the button is ignored until it ends. */
let busy = false;
/** Set while Done writes the session, so the view closing doesn't end it twice. */
let applying = false;
/** Checks ToScale's file permissions; with true, asks for missing ones (permissions.ts). */
const ensurePermissions = permissionGate(PluginManager, log);

/** A native wait (WaitModule.kt): JS timers stall while the plugin view is closed. */
const Wait: {wait(ms: number): Promise<void>} | undefined = NativeModules.ToScaleWait;

/** Draft mode's session (0.9.0, at the end of this file), or null when it isn't open. */
type DraftSession = {
  path: string;
  page: number;
  /** The page's width in px. */
  width: number;
  /** The session's scale: the page's, or for a page with no scale note, the one picked in the card. */
  scaleN: number;
  /** What new lines measure in (Settings > Units, which the card can change mid-session). */
  unit: Unit;
  /**
   * The page's scale note when Draft opened, or null: Done writes one if there's none, or rewrites
   * it if the card changed the scale (only an empty page's can change).
   */
  note: {scaleN: number; rect: Rect} | null;
  /** Nothing but its scale note is on the page; null until checked (only a page with a note is). */
  pageEmpty: boolean | null;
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
  /** Every page line Draft's view was given (view.segs), by index: what Dim keeps joined. */
  lines: Seg[];
  /** Their ink widths in px (view.segW): a page line Dim moves is drawn this wide until Done. */
  segW: number[];
  /** Each page circle's ToScale label ("Ø3ft"), or null: Dim finds a circle by it. */
  circleLabels: (PageText | null)[];
  /** Each page circle's leader, if its label is on one: its diagonal's and shoulder's indices in `lines`. */
  circleLeaders: number[][];
  /** The next id Dim gives a step or a line (DIM_ID_BASE up): DraftView counts its own from 1. */
  nextId: number;
  /** The session's steps, oldest first, as DraftView has them: Draft's Undo takes back the last. */
  steps: DraftStep[];
  /** The page's labels as Convert last left them, with the exact lengths they stand for. */
  known: KnownLabel[];
  /** What Select has taken (0.14.0), by dim.ts key, in the order taken. */
  sel: string[];
  /** For each of `lines`, where the door it is the leaf of shuts, or null: Copy swings a copy from there. */
  doorShut: (Point | null)[];
  /**
   * For each of `lines` that Trim and Dim leave alone (a dashed line, its dashes joined up, or a
   * door's leaf), its ToScale label, or null: Copy labels a copy from it.
   */
  fixedLabels: (PageText | null)[];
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

// ---------- Cards ----------

/** Plugin view lifecycle: state 3 means the view closed. Under Draft, that ends the session. */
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
  store.set({mode: 'idle', draft: null});
  PluginCommAPI.clearElementCache();
}

// ---------- Draft's settings card (0.12.0) ----------

/** The scale picked is also the one new pages start at (Matt, 2026-12-04: one scale setting). */
const pickScale = (n: number) => updateSettings(x => ({...x, defaultScaleN: n}));

/**
 * Why the session's scale can't change now, or null if it can: once something is drawn this
 * session, or on a page that has a scale note and a drawing (Matt, 2026-12-04: no rescaling). A page
 * with no scale note can always take one, handwriting or not.
 */
function scaleLock(s: DraftSession): ScaleLock {
  if (s.steps.length) {
    return 'session';
  }
  if (s.note && s.pageEmpty !== true) {
    return s.pageEmpty === null ? 'checking' : 'page';
  }
  return null;
}

/** Why the Custom keypad's scale was refused, on its info line. */
const LOCKED: Record<Exclude<ScaleLock, null>, string> = {
  session: 'Something is drawn: the scale stays',
  page: 'The page has a drawing: its scale stays',
  checking: 'Still reading the page',
};

/** Draft's gear (DraftView's "ToScaleDraftGear", index.js): the settings card over the view. */
export function openDraftCard() {
  const bar = store.get().draft;
  if (!draft || !bar || !bar.view || bar.finalizing || bar.card) {
    return;
  }
  store.set({draft: {...bar, card: 'gear', convert: null}});
  log('draft.card', {card: 'gear', scaleLock: bar.scaleLock});
}

/** Start, Close, ✕ or a tap outside the card: back to drawing, at the scale and units it shows. */
export function closeDraftCard() {
  const bar = store.get().draft;
  if (!bar || !bar.card || converting || editing) {
    return;
  }
  dimTarget = null;
  arraySpacing = null;
  rotatePivot = null;
  cornerPick = null;
  // Corner framed its two lines while its keypad was up.
  const sel = bar.card === 'corner' ? NO_SELECTION : bar.sel;
  store.set({draft: {...bar, card: null, dim: null, array: null, rotate: null, corner: null, sel}});
  log('draft.card', {card: null, was: bar.card, scaleN: draft && draft.scaleN, unit: draft && draft.unit});
}

/** Gives Draft's view the session's units, scale and length step. */
function showScale(s: DraftSession) {
  const bar = store.get().draft;
  if (!bar || !bar.view || draft !== s) {
    return;
  }
  const v = bar.view;
  store.set({draft: {...bar, view: {...v, unit: s.unit, scaleN: s.scaleN, step: draftStep(s.unit, s.scaleN, v.pxPerMm)}}});
}

/**
 * The card's scale buttons, and Custom: the session's scale, which Done writes on the page, and the
 * one new pages start at. Returns why it can't change, or null.
 */
export function pickDraftScale(n: number): string | null {
  const s = draft;
  if (!s) {
    return 'Draft is closed';
  }
  const lock = scaleLock(s);
  if (lock) {
    log('draft.scale', {n, refused: lock});
    return LOCKED[lock];
  }
  pickScale(n);
  if (s.scaleN !== n) {
    s.scaleN = n;
    showScale(s);
    log('draft.scale', {n, note: s.note && s.note.scaleN});
  }
  return null;
}

/**
 * The card's units, any time (Matt, 2026-12-06): lines drawn from now on measure in them; labels
 * already placed, in the note or in the session, keep theirs.
 */
export function setDraftUnit(unit: Unit) {
  updateSettings(x => ({...x, unit}));
  const s = draft;
  if (s && s.unit !== unit) {
    s.unit = unit;
    showScale(s);
    log('draft.unit', {unit});
  }
}

/** Convert labels is running: the card stays up and its buttons wait. */
let converting = false;

const KIND_NAME: Record<LabelKind, string> = {in: 'inches', ftin: 'feet and inches', mm: 'mm'};

/**
 * The card's Convert labels, mid-session (Matt, 2026-12-06): every ToScale label on the page is
 * rewritten in `to` (an Undo step each in the note, with Draft's view still open), and so are the
 * session's labels, which Draft's view draws until Done. The page's text is read again first, so the
 * session's labels are placed clear of the page's new ones, and the old labels of page lines Trim
 * cut are what the page now holds.
 */
export async function convertDraftLabels(to: LabelKind) {
  const s = draft;
  const bar = store.get().draft;
  if (!s || !bar || converting || applying) {
    return;
  }
  converting = true;
  store.set({draft: {...bar, convert: CONVERTING}});
  let note: string;
  try {
    if (s.building) {
      await s.building; // no page edits while a sticker is built
    }
    const r = await convertLabels(s.path, s.page, s.width, to, s.known);
    s.known = r.known;
    await rereadTexts(s);
    const mine = convertSessionLabels(s, to);
    const n = r.changed + mine;
    const failed = r.failed ? ` ${r.failed} on the page couldn't be: Undo reverses the others.` : '';
    note =
      r.labels + s.drawn.filter(L => L.label).length === 0
        ? 'No ToScale labels on this page or in this session yet.'
        : n === 0 && !r.failed
          ? `The labels are in ${KIND_NAME[to]} already.`
          : `${n === 1 ? 'One label' : `${n} labels`} rewritten in ${KIND_NAME[to]}.${failed}`;
    log('draft.convert', {to, page: r, session: mine});
  } catch (e) {
    log('draft.convert.throw', errorText(e));
    note = 'Something went wrong; some labels may have changed. Undo reverses them.';
  } finally {
    converting = false;
  }
  if (draft === s) {
    showSession(s);
    const b = store.get().draft;
    if (b) {
      store.set({draft: {...b, convert: note}});
    }
  }
}

/**
 * The page's text boxes read again (after Convert labels rewrote them): the spots taken are the
 * page's boxes, but not the labels of page lines Trim cut (Done rewrites those), plus the session's
 * labels; and each page line's label is the one now beside it.
 */
async function rereadTexts(s: DraftSession) {
  const d = await readDrawing(s.path, s.page, s.width);
  for (const ps of s.segs) {
    if (ps && ps.label) {
      const now = d.texts.find(t => t.label && t.line && findSeg(ps.seg, [t.line], 2) === 0);
      if (now) {
        ps.label = now;
      } else {
        log('draft.convert.lost', {seg: ps.seg, label: ps.label.text});
      }
    }
  }
  const found = circleLabelsOf(d.texts, s.circles, s.lines);
  s.circleLabels = found.labels;
  s.circleLeaders = found.leaders;
  const cut = new Set<PageText | null>([...cutPages(s).map(n => s.segs[n] && (s.segs[n] as PageSeg).label), ...cutCircles(s).map(n => s.circleLabels[n])]);
  // An area label from the note is the session's to place: its box is taken through the session's line.
  for (const L of s.drawn) {
    const was = L.area && L.area.page;
    const now = was ? d.texts.find(t => t.text === was.text && sameSpot(t.rect, was.rect)) : undefined;
    if (L.area && was && now) {
      if (asOnPage(L) && L.box) {
        L.box = {...L.box, rect: now.rect};
      }
      L.area = {...L.area, page: now};
      cut.add(now);
    }
  }
  const page = d.texts.filter(t => !cut.has(t)).map(t => t.rect);
  const mine = s.drawn.flatMap(L => (L.box ? [L.box.rect] : []));
  s.taken = [...page, ...mine];
}

/**
 * The session's labels in `to`, each changed one placed again for its new text. A circle's keeps
 * its "Ø". One Convert wrote converts from the exact length it stands for, so converting back
 * gives the label it was. Returns how many changed.
 */
function convertSessionLabels(s: DraftSession, to: LabelKind): number {
  const changes: [DraftLine, ExactLabel][] = [];
  let areas = 0;
  for (const L of s.drawn) {
    if (L.area && L.label && L.box) {
      // An area's label: in square metres or feet, kept centred where it is.
      const next = areaText(L.area.px2, to === 'mm', s.scaleN, pxPerMm(s.width));
      if (next !== L.label) {
        untake(s, L.box.rect);
        L.label = next;
        L.box = {...L.box, rect: refitLabel(L.box.rect, L.box.align, next)};
        s.taken.push(L.box.rect);
        areas++;
      }
      continue;
    }
    if (L.label && L.box) {
      const next = convertExact(L.label, to, L.exact);
      if (next && next.text !== L.label) {
        changes.push([L, next]);
      }
    }
  }
  changes.forEach(([L]) => untake(s, (L.box as LabelBox).rect));
  changes.forEach(([L, next]) => {
    labelLine(s, L, next.text, (L.box as LabelBox).side);
    L.exact = next;
  });
  return changes.length + areas;
}

// ---------- Draft mode (0.9.0) ----------

/** Draft's bars before anything is drawn. */
const freshBar = (tool: DraftTool): DraftState => ({
  view: null,
  lines: 0,
  circles: 0,
  trims: 0,
  dims: 0,
  areas: 0,
  failed: 0,
  labels: [],
  masks: [],
  tool,
  finalizing: false,
  card: null,
  dim: null,
  array: null,
  rotate: null,
  corner: null,
  flip: false,
  extend: false,
  chamfer: false,
  noted: false,
  scaleLock: null,
  convert: null,
  sel: NO_SELECTION,
  moves: 0,
  extended: 0,
  corners: 0,
});

/**
 * The Plugins menu's ToScale button (showType 1: the host has opened the view). Shows the bar at
 * once, then reads the page: its scale, its lines (for snapping and label spots) and the note's
 * pen, and gives the native view what it needs. On a page with no scale note the settings card
 * opens over it, at the scale last picked (Matt, 2026-12-06).
 */
export async function openDraft() {
  if (busy) {
    log('draft.busy');
    return;
  }
  busy = true;
  store.set({mode: 'draft', draft: freshBar('line')});
  try {
    await loadSettings(); // read once at boot: this waits only if a tap beats it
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
    // Each line's ink width, to paint over where Trim cuts it and to draw again where a painted-over
    // label sat on it: 0 for dashes joined up, which aren't one of the page's lines.
    const segW = lines.map(l => {
      const i = d.lines.indexOf(l);
      return i < 0 ? 0 : Math.max(1, inkPx(d.lineEls[i].pen.width));
    });
    const found0 = circleLabelsOf(d.texts, d.circles, lines);
    const session: DraftSession = {
      path,
      page,
      width,
      scaleN,
      unit: s.unit,
      note: ps ? {scaleN: ps.scaleN, rect: ps.noteRect} : null,
      pageEmpty: null,
      pen,
      marks: [...d.marks],
      taken: d.texts.map(t => t.rect),
      drawn: [],
      segs,
      circles: d.circles,
      lines,
      segW,
      circleLabels: found0.labels,
      circleLeaders: found0.leaders,
      nextId: DIM_ID_BASE,
      steps: [],
      known: [],
      sel: [],
      doorShut: lines.map(l => {
        const door = found.find(x => x.leaf === l);
        return door ? door.shut : null;
      }),
      fixedLabels: fixedLabelsOf(d.texts, lines, segs, scaleN, width),
      failed: 0,
      version: 0,
      built: null,
      building: null,
    };
    draft = session;
    findPageAreas(session, d.texts);
    const ends = found.flatMap(x => [x.shut.x, x.shut.y]);
    const segTrim = segs.map(x => (x ? 1 : 0));
    const circles = d.circles.flatMap(c => [c.c.x, c.c.y, c.r, Math.max(1, inkPx(c.pen.width))]);
    const view = {unit: s.unit, scaleN, pxPerMm: k, step: draftStep(s.unit, scaleN, k), segs: segsOf(lines), segW, segTrim, ends, circles, inkWidth: Math.max(2, inkPx(pen.width))};
    const bar = store.get().draft;
    store.set({draft: {...freshBar(bar ? bar.tool : 'line'), view, card: ps ? null : 'start', noted: !!ps, scaleLock: scaleLock(session)}});
    if (ps) {
      // Whether a page with a scale note may still change scale (only while it's empty): checked
      // while drawing goes on.
      pageIsEmpty(path, page)
        .then(empty => {
          session.pageEmpty = empty;
          showSession(session);
        })
        .catch(e => log('draft.empty.throw', errorText(e)));
    }
    log('draft.open', {
      page,
      scaleN,
      noted: !!ps,
      unit: s.unit,
      step: view.step,
      lines: d.lines.length,
      dots: d.lines.length - undotted.length,
      doors: found.map(x => x.shut),
      joined: lines.length,
      trimmable: segs.filter(x => x).length,
      circles: d.circles.map(c => ({c: c.c, r: c.r, w: c.pen.width})),
      circleLabels: session.circleLabels.map((t, i) => t && {text: t.text, leader: session.circleLeaders[i]}),
      pageAreas: session.drawn.filter(L => L.area).map(L => L.label),
      pen,
      labels: s.draftLabels,
    });
  } catch (e) {
    log('draft.open.throw', errorText(e));
    store.set({mode: 'message', message: 'Something went wrong opening Draft. Nothing was changed.', draft: null});
  }
}

/**
 * The ToScale labels of the page's lines that Trim and Dim leave alone (`segs` null: a dashed line's
 * dashes joined up, a door's leaf), matched as labels are to lines (drawing.ts matchLabels), here to
 * the lines as Draft joins them; null for the rest.
 */
function fixedLabelsOf(texts: PageText[], lines: Seg[], segs: (PageSeg | null)[], scaleN: number, width: number): (PageText | null)[] {
  const labels = texts.filter(t => t.label);
  const matched = matchLabels(labels, lines, scaleN, width);
  return lines.map((l, n) => {
    if (segs[n]) {
      return null;
    }
    const i = matched.indexOf(l);
    return i >= 0 ? labels[i] : null;
  });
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
 * One step, as DraftView's: a line drawn, a shape, a trim or a Dim. The lines it added to the
 * session and took out of it (copies of those whose labels it moved, and area labels it changed,
 * too: settleLabels), and the page's lines and circles it first took out (indices into
 * DraftSession.segs and .circles).
 */
type DraftStep = {
  id: number;
  added: DraftLine[];
  removed: DraftLine[];
  cutPages: number[];
  cutCircles: number[];
  dim?: boolean;
  trim?: boolean;
  moved?: boolean;
  extended?: boolean;
  corner?: boolean;
};

/**
 * Adds what settleLabels did to `step`, which it followed: a label the step put in itself and
 * settling replaced (an area label carried with its shape, then placed again) comes off the step's
 * `added` rather than going on its `removed`, so Undo doesn't bring it back.
 */
function addSettled(step: DraftStep, settled: {added: DraftLine[]; removed: DraftLine[]}) {
  const own = new Set(step.added);
  step.added = step.added.filter(L => !settled.removed.includes(L));
  step.removed.push(...settled.removed.filter(L => !own.has(L)));
  step.added.push(...settled.added);
}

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
  /** A circle Dim made of the page's circle `pageCircle` (an index into DraftSession.circles), or -1. */
  pageCircle: number;
  /** A door's shut point, where its swing ends: Dim swings it again from there. */
  shut?: Point;
  /** A circle's label's leader (labels.ts leaderSpots), written with it in the dash pen; in `marks` too. */
  leader?: Seg[];
  /** What's left of a page circle's leader once Dim moved it: never a line Dim resizes. */
  isLeader?: boolean;
  /**
   * An Area label's (no ink, just the label): the shape's area in page px², and its middle. `page`
   * is the area label in the note it stands for (findPageAreas): Done rewrites that one, and only
   * if Convert, a Dim or a line drawn changed it (asOnPage).
   */
  area?: {px2: number; centre: Point; page?: PageText};
  /** Its label as Convert wrote it, and the exact length that stands for: the next Convert starts there. */
  exact?: ExactLabel;
};

/**
 * Draft keeps its labels this far from other text boxes. A lasso catches a box it only touches, even
 * 2 px off (seen on the Nomad), so a later lasso of one label (Convert's, or Done's rewrite of a
 * trimmed line's) would catch its neighbour.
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
  // DraftView's arcDots ends the swing with a dot that starts exactly where the door shuts.
  const shut = dots && dots.length ? dots[dots.length - 1].start : undefined;
  const L: DraftLine = {id: Number(e.id), a, b, value, tool, ink, label: null, box: null, marks, page: -1, pageCircle: -1, shut};
  const crossed = freeCrossed(s, marks);
  if (getSettings().draftLabels && value > 0) {
    labelLine(s, L);
  }
  s.drawn.push(L);
  const settled = settleLabels(s, L.marks, crossed);
  s.steps.push({id: L.id, added: [L, ...settled.added], removed: settled.removed, cutPages: [], cutCircles: []});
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
    settled: settledLog(settled),
    snaps: {start: e.startSnapped, end: e.endSnapped, startOnLine: e.startOnLine, endOnLine: e.endOnLine, aligned: e.aligned, angle: e.angleSnapped, length: e.lengthSnapped},
    moves: e.moves,
    ms: e.ms,
    error: dashes && !dashes.length ? 'no dashes' : undefined,
  });
}

/**
 * Gives a line its label, `text` or its length in the session's units: beside its middle, clear of
 * the page's ink and labels and of what Draft has added, on the side `prefer` if that's clear (a
 * label placed again keeps its side, so a shape's stays outside it). A circle's ("Ø3ft") goes on a
 * leader (placeLeader).
 */
function labelLine(s: DraftSession, L: DraftLine, text?: string, prefer?: LabelSide) {
  const c = L.ink.length === 1 ? L.ink[0].circle : undefined;
  if (text === undefined) {
    const t = labelText(L.value, s.unit === 'mm' ? 'mm' : 'ftin');
    text = c ? `Ø${t}` : t;
  }
  if (text !== L.label) {
    L.exact = undefined; // what Convert knew was for the old text
  }
  L.label = text;
  if (c) {
    placeLeader(s, L, c.c, c.r, text);
    return;
  }
  const spot = spotFor({start: L.a, end: L.b}, L.label, clearOf(s.marks, s.taken.map(r => grow(r, LABEL_GAP_PX))), s.marks, prefer);
  s.taken.push(spot.box.rect);
  L.box = spot.box;
}

/** Leader points this far apart are checked for room, past this far from the circle. */
const LEADER_CHECK_PX = 6;

/**
 * A circle's label on a leader (labels.ts leaderSpots, Matt 2026-12-06): the first spot whose box,
 * and whose leader past its tip, are clear of other ink and labels and on the drawing area; else
 * the first on the area. The leader replaces any it had, and joins its marks, so later labels keep
 * off it too.
 */
function placeLeader(s: DraftSession, L: DraftLine, c: Point, r: number, text: string) {
  dropLeader(s, L);
  const own = new Set(L.marks);
  const isClear = clearOf(
    s.marks.filter(m => !own.has(m)),
    s.taken.map(q => grow(q, LABEL_GAP_PX)),
  );
  const pathClear = (path: Point[]) => {
    for (let i = 0; i + 1 < path.length; i++) {
      const len = distance(path[i], path[i + 1]);
      for (let at = i === 0 ? LEADER_CHECK_PX : 0; at <= len; at += LEADER_CHECK_PX) {
        const f = len ? at / len : 0;
        const x = path[i].x + (path[i + 1].x - path[i].x) * f;
        const y = path[i].y + (path[i + 1].y - path[i].y) * f;
        const box = {left: x - 2, top: y - 2, right: x + 2, bottom: y + 2};
        if (!onArea(box) || !isClear(box)) {
          return false;
        }
      }
    }
    return true;
  };
  const spots = leaderSpots(c, r, text);
  // With no spot clear of everything, one clear of other labels at least: ink under a label still
  // reads, a label on a label doesn't.
  const offLabels = clearOf(
    [],
    s.taken.map(q => grow(q, LABEL_GAP_PX)),
  );
  const spot =
    spots.find(q => onArea(q.box.rect) && isClear(q.box.rect) && pathClear(q.path)) ||
    spots.find(q => onArea(q.box.rect) && offLabels(q.box.rect)) ||
    spots.find(q => onArea(q.box.rect)) ||
    spots[0];
  L.box = spot.box;
  L.leader = [
    {start: spot.path[0], end: spot.path[1], w: DASH_INK_PX},
    {start: spot.path[1], end: spot.path[2], w: DASH_INK_PX},
  ];
  L.marks.push(...L.leader);
  s.marks.push(...L.leader);
  s.taken.push(spot.box.rect);
}

/** Takes a circle's leader off it, and out of the marks. */
function dropLeader(s: DraftSession, L: DraftLine) {
  if (L.leader) {
    const old = new Set<Seg>(L.leader);
    L.marks = L.marks.filter(m => !old.has(m));
    s.marks = s.marks.filter(m => !old.has(m));
    L.leader = undefined;
  }
}

/** A circle's leader as ink, in the dash pen. */
const leaderInk = (s: DraftSession, L: DraftLine): Ink[] => (L.leader || []).map(q => ({seg: {start: q.start, end: q.end}, pen: dashPen(s.pen)}));

/** A line's ink, with its label's leader if it has one (a circle's). */
const inkOf = (s: DraftSession, L: DraftLine): Ink[] => (L.leader ? [...L.ink, ...leaderInk(s, L)] : L.ink);

/**
 * An area label from the note that reads as it does there, where it is there: the note shows it,
 * and Done leaves it (converted and back, it's as it was).
 */
const asOnPage = (L: DraftLine): boolean => !!(L.area && L.area.page && L.label === L.area.page.text && L.box && sameSpot(L.box.rect, L.area.page.rect));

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
    const L: DraftLine = {id: Number(q.id), a, b, value, tool: dashed ? 'dashed' : 'line', ink, label: null, box: null, marks, page, pageCircle: -1};
    if (labelled && value > 0) {
      labelLine(s, L);
    }
    return L;
  });
  s.drawn.push(...added);
  // The step first, so the page line it cut is out of the shapes areas are found in.
  const step: DraftStep = {id, added: [...added], removed: old ? [old] : [], cutPages: target < 0 ? [page] : [], cutCircles: [], trim: true};
  s.steps.push(step);
  const settled = settleLabels(s, [], []);
  addSettled(step, settled);
  s.version++;
  showSession(s);
  buildSticker(s);
  log('draft.trim', {id, target, page, pieces: added.map(L => ({id: L.id, a: L.a, b: L.b, value: L.value, label: L.label})), settled: settledLog(settled), cut: e.cut, ms: e.ms});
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
    const L: DraftLine = {id: Number(q.id), a, b, value, tool: dashes ? 'dashed' : kind, ink, label: null, box: null, marks, page: -1, pageCircle: -1};
    added.push(L);
  }
  for (const q of Array.isArray(e.circles) ? e.circles : []) {
    const c = {x: Number(q.cx), y: Number(q.cy)};
    const r = Number(q.r);
    const marks = circleMarks(c, r, inkPx(pen.width));
    s.marks.push(...marks);
    added.push({id: Number(q.id), a: c, b: c, value: Number(q.value), tool: kind, ink: [{seg: {start: c, end: c}, pen, circle: {c, r}}], label: null, box: null, marks, page: -1, pageCircle: -1});
  }
  if (!added.length) {
    log('draft.shape.empty', {id, kind});
    return;
  }
  const crossed = freeCrossed(
    s,
    added.flatMap(L => L.marks),
  );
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
  const settled = settleLabels(
    s,
    added.flatMap(L => L.marks),
    crossed,
  );
  s.steps.push({id, added: [...added, ...settled.added], removed: settled.removed, cutPages: [], cutCircles: []});
  s.version++;
  showSession(s);
  buildSticker(s);
  log('draft.shape', {
    id,
    kind,
    settled: settledLog(settled),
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
 * step back already, a line drawn (and its label), a shape, a trim or a Dim. None of it is in the
 * note, so here too it is only taken back: what it added is forgotten, and what it took out comes
 * back, the labels of page lines and circles it took out too.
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
  retake(s, step.cutPages, step.cutCircles);
  s.version++;
  showSession(s);
  buildSticker(s);
  // What the step put in is gone: the selection keeps what's still there.
  showSelection(s);
  log('draft.undo', {id: step.id, dim: step.dim, added: step.added.map(L => L.id), restored: step.removed.map(L => L.id), cutPages: step.cutPages, cutCircles: step.cutCircles, left: s.drawn.length});
}

/** The page lines Trim cut or Dim changed (indices into DraftSession.segs). */
const cutPages = (s: DraftSession): number[] => [...new Set(s.steps.flatMap(x => x.cutPages))];

/** The page circles Dim changed (indices into DraftSession.circles). */
const cutCircles = (s: DraftSession): number[] => [...new Set(s.steps.flatMap(x => x.cutCircles))];

/** The spots of the labels of page lines and circles a step took out, taken again (its undo, or a Dim refused). */
function retake(s: DraftSession, pages: number[], circles: number[]) {
  for (const n of pages) {
    const ps = s.segs[n];
    if (ps && ps.label) {
      s.taken.push(ps.label.rect);
    }
  }
  for (const n of circles) {
    const t = s.circleLabels[n];
    if (t) {
      s.taken.push(t.rect);
    }
  }
}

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

// ---------- Dim (0.13.0) ----------

/**
 * Draft's view, for what JS works out itself (DraftModule.kt): Dim's edits, each one of the view's
 * Undo steps, and hints by the pen.
 */
const DraftNative: {edit(e: any): Promise<boolean>; hint(text: string, x: number, y: number): void} | undefined = NativeModules.ToScaleDraft;

/** Dim's ids, for its steps and lines: DraftView counts its own from 1, so they never meet. */
const DIM_ID_BASE = 1000000;
/** A tap this near a label's box is on it. */
const DIM_HIT_PX = 12;
/** Dim won't make a line shorter than this. */
const DIM_MIN_PX = 4;
/** A circle's label sits by the line across its top (labelLine): its middle within this of it. */
const CIRCLE_LABEL_REACH_PX = 80;

/**
 * Each page circle's ToScale label, a "Ø" text box whose length parses, and its leader. On a leader
 * (0.13.0, labels.ts leaderSpots): a line from the circle's edge pointing straight out from its
 * centre, a flat shoulder from its other end, and the label by the shoulder's end; the leader is
 * the two lines' indices in `lines`. Else, as 0.12.0 placed them, the label whose middle is nearest
 * the line across the circle's top, within CIRCLE_LABEL_REACH_PX, with no leader. A label goes to
 * one circle only.
 */
function circleLabelsOf(texts: PageText[], circles: PageCircle[], lines: Seg[]): {labels: (PageText | null)[]; leaders: number[][]} {
  const used = new Set<PageText>();
  const isLabel = (t: PageText) => !used.has(t) && t.text.startsWith('Ø') && !!parseLabel(t.text.slice(1));
  const onLeader = (c: PageCircle): {t: PageText; lead: number[]} | null => {
    for (let i = 0; i < lines.length; i++) {
      for (const [tip, elbow] of [
        [lines[i].start, lines[i].end],
        [lines[i].end, lines[i].start],
      ]) {
        const dt = distance(tip, c.c);
        const len = distance(tip, elbow);
        if (Math.abs(dt - c.r) > 3 || len < 8 || distance(elbow, c.c) < dt + len - 3) {
          continue; // not from the edge, straight out
        }
        for (let j = 0; j < lines.length; j++) {
          for (const [near, far] of [
            [lines[j].start, lines[j].end],
            [lines[j].end, lines[j].start],
          ]) {
            const run = Math.abs(far.x - near.x);
            if (j === i || distance(near, elbow) > 3 || Math.abs(far.y - near.y) > 2 || run < 8 || run > 60) {
              continue;
            }
            const right = far.x > near.x;
            const t = texts.find(q => {
              const gap = right ? q.rect.left - far.x : far.x - q.rect.right;
              return isLabel(q) && Math.abs((q.rect.top + q.rect.bottom) / 2 - far.y) <= 8 && gap >= -4 && gap <= 30;
            });
            if (t) {
              return {t, lead: [i, j]};
            }
          }
        }
      }
    }
    return null;
  };
  const labels: (PageText | null)[] = [];
  const leaders: number[][] = [];
  for (const c of circles) {
    let found = onLeader(c);
    if (!found) {
      let bestD = CIRCLE_LABEL_REACH_PX;
      for (const t of texts) {
        if (!isLabel(t)) {
          continue;
        }
        const mid = {x: (t.rect.left + t.rect.right) / 2, y: (t.rect.top + t.rect.bottom) / 2};
        const d = segDistance(mid, {x: c.c.x - c.r, y: c.c.y - c.r}, {x: c.c.x + c.r, y: c.c.y - c.r});
        if (d < bestD) {
          bestD = d;
          found = {t, lead: []};
        }
      }
    }
    if (found) {
      used.add(found.t);
    }
    labels.push(found ? found.t : null);
    leaders.push(found ? found.lead : []);
  }
  return {labels, leaders};
}

/**
 * The label Dim's keypad is open for: what it measures (a dim.ts key: `k` and a session line's id,
 * `p` and a page line's index, `c` and a page circle's), its text, kind and length in mm, whether
 * it's a circle's, and how far down the page it is.
 */
type DimTarget = {key: string; text: string; kind: LabelKind; circle: boolean; mm: number; y: number};
let dimTarget: DimTarget | null = null;
/**
 * A Dim, or a Move, Copy or Delete, is going into the view: Dim's keypad stays up until it has, and
 * other taps wait.
 */
let editing = false;

/**
 * The label nearest a tap at `p`, within DIM_HIT_PX of its box: of a line or circle of the session,
 * or of a page line or circle Dim can change (not one Trim or Dim already took out: its pieces'
 * labels stand for it). Null if none, or if its text isn't a length.
 */
function labelAt(s: DraftSession, p: Point): DimTarget | null {
  let best: DimTarget | null = null;
  let bestD = Infinity;
  const consider = (key: string, text: string, rect: Rect) => {
    const r = grow(rect, DIM_HIT_PX);
    if (p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom) {
      return;
    }
    const circle = text.startsWith('Ø');
    const parsed = parseLabel(circle ? text.slice(1) : text);
    const mid = {x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2};
    const d = distance(mid, p);
    if (parsed && d < bestD) {
      bestD = d;
      best = {key, text, kind: parsed.kind, circle, mm: parsed.mm, y: mid.y};
    }
  };
  for (const L of s.drawn) {
    if (L.label && L.box) {
      consider(`k${L.id}`, L.label, L.box.rect);
    }
  }
  const cut = new Set(cutPages(s));
  s.segs.forEach((ps, n) => {
    if (ps && ps.label && !cut.has(n)) {
      consider(`p${n}`, ps.label.text, ps.label.rect);
    }
  });
  const cutC = new Set(cutCircles(s));
  s.circleLabels.forEach((t, n) => {
    if (t && !cutC.has(n)) {
      consider(`c${n}`, t.text, t.rect);
    }
  });
  return best;
}

/**
 * Everything Dim may move or must keep joined to, by dim.ts key: the session's lines and circles
 * (Polygon's sides, doors), the page's lines and circles not taken out. Page lines Trim leaves
 * alone (a dashed line's dashes, a door's leaf) are fixed: they hold what they join, but don't move.
 * Circles' leaders aren't in it: they go with their labels (leaderMoves).
 */
function dimWorld(s: DraftSession): DimWorld {
  const w: DimWorld = {lines: [], circles: []};
  // A circle's leader moves with its label, never as a line of the drawing.
  const leaders = new Set(s.circleLeaders.flat());
  for (const L of s.drawn) {
    const c = L.ink.length === 1 ? L.ink[0].circle : undefined;
    if (L.isLeader || L.area) {
      continue;
    }
    if (c) {
      w.circles.push({key: `k${L.id}`, c: c.c, r: c.r});
    } else {
      w.lines.push({key: `k${L.id}`, a: L.a, b: L.b, polygon: L.tool === 'polygon', door: L.tool === 'door'});
    }
  }
  const cut = new Set(cutPages(s));
  s.lines.forEach((l, n) => {
    if (!cut.has(n)) {
      if (!leaders.has(n)) {
        const line: DimLine = s.segs[n] ? {key: `p${n}`, a: l.start, b: l.end} : {key: `f${n}`, a: l.start, b: l.end, fixed: true};
        w.lines.push(line);
      }
    }
  });
  const cutC = new Set(cutCircles(s));
  s.circles.forEach((c, n) => {
    if (!cutC.has(n)) {
      w.circles.push({key: `c${n}`, c: c.c, r: c.r});
    }
  });
  return w;
}

/** What Dim's keypad is for: a circle's diameter, a door's width, a regular polygon's side, or a line's length. */
function dimWhat(s: DraftSession, t: DimTarget): 'line' | 'door' | 'polygon' | 'circle' {
  if (t.circle) {
    return 'circle';
  }
  const L = t.key[0] === 'k' ? s.drawn.find(x => x.id === Number(t.key.slice(1))) : undefined;
  if (L && L.tool === 'door') {
    return 'door';
  }
  return regularPolygon(dimWorld(s), t.key) ? 'polygon' : 'line';
}

/**
 * A tap with Dim (index.js listens for DraftView's "ToScaleDraftDim"): the keypad for the label
 * there, over the locked view, on the half of the page away from it; else a hint by the pen.
 */
export function onDraftDim(e: any) {
  const s = draft;
  const bar = store.get().draft;
  if (!s || !e || !bar || !bar.view || bar.card || bar.finalizing || editing) {
    return;
  }
  const p = {x: Number(e.x), y: Number(e.y)};
  const t = labelAt(s, p);
  if (!t) {
    if (DraftNative) {
      DraftNative.hint('Tap a label to change its length', p.x, p.y);
    }
    log('draft.dim.miss', {p});
    return;
  }
  dimTarget = t;
  const what = dimWhat(s, t);
  store.set({draft: {...bar, card: 'dim', dim: {current: t.text, unit: t.kind === 'mm' ? 'mm' : 'ftin', what, top: t.y > BAR_TOP / 2}}});
  log('draft.dim.open', {p, key: t.key, text: t.text, what});
}

/**
 * The keypad's Set: what the label measures takes the length typed (dim.ts says how, and what
 * follows), and the label reads it, in the kind typed: "126in", or "10ft 6in" with ft tapped, or
 * mm. Returns why it can't, or null once the view has it and the card is closed.
 */
export async function setDimLength(entry: Entry): Promise<string | null> {
  const s = draft;
  const t = dimTarget;
  const bar = store.get().draft;
  if (!s || !t || !bar || !bar.dim) {
    return 'Draft is closed';
  }
  if (editing) {
    return null;
  }
  const unit = bar.dim.unit;
  const v = entryValue(entry, unit);
  if (!v.ok) {
    return v.reason === 'empty' ? 'Type a length' : v.reason === 'zero' ? 'It must be longer than 0' : 'Not a length';
  }
  const px = lengthToPx(v.value, unit, s.scaleN, pxPerMm(s.width));
  const text = (t.circle ? 'Ø' : '') + labelText(v.value, entryKind(entry, unit));
  const world = dimWorld(s);
  let edit: DimEdit | null;
  if (t.circle) {
    edit = resizeCircle(world, t.key, px);
  } else {
    const poly = regularPolygon(world, t.key);
    edit = poly ? resizePolygon(world, poly, px) : resizeLine(world, t.key, px);
  }
  if (!edit) {
    log('draft.dim.none', {key: t.key, px});
    return "That can't be resized";
  }
  const leads = leaderMoves(s, edit);
  if (editCollapses(edit, DIM_MIN_PX)) {
    return 'Too short to draw at this scale';
  }
  if (!editFits(edit, TOOLBAR_LEFT, BAR_TOP)) {
    return "That won't fit on the page";
  }
  editing = true;
  let done = false;
  try {
    done = !!(await applyDim(s, edit, leads, {t, text, typedMm: toMm(v.value, unit)}));
  } catch (err) {
    log('draft.dim.throw', errorText(err));
  } finally {
    editing = false;
  }
  if (!done) {
    return "Couldn't change the drawing";
  }
  closeDraftCard();
  return null;
}

// ---------- Measure and Area (0.13.0) ----------

/** What Measure read (index.js listens for "ToScaleDraftMeasure"): the view shows it; this logs it. */
export function onDraftMeasure(e: any) {
  log('draft.measure', {how: e && e.how, text: e && e.text, from: e && {x: e.x0, y: e.y0}, to: e && {x: e.x1, y: e.y1}});
}

/**
 * The lines and circles Area finds shapes in: the session's (not leaders or area labels) and the
 * page's that nothing took out (not circles' leaders).
 */
function areaWorld(s: DraftSession): {segs: AreaSeg[]; circles: AreaCircle[]} {
  const cut = new Set(cutPages(s));
  const cutC = new Set(cutCircles(s));
  const leaders = new Set(s.circleLeaders.flat());
  const segs: AreaSeg[] = [];
  const circles: AreaCircle[] = [];
  for (const L of s.drawn) {
    const c = L.ink.length === 1 ? L.ink[0].circle : undefined;
    if (L.isLeader || L.area) {
      continue;
    }
    if (c) {
      circles.push({c: c.c, r: c.r});
    } else {
      segs.push({a: L.a, b: L.b});
    }
  }
  s.lines.forEach((l, n) => {
    if (!cut.has(n) && !leaders.has(n)) {
      segs.push({a: l.start, b: l.end});
    }
  });
  s.circles.forEach((c, n) => {
    if (!cutC.has(n)) {
      circles.push({c: c.c, r: c.r});
    }
  });
  return {segs, circles};
}

/**
 * A shape's area in page px²: one of flat and upright sides has them tidied to whole steps first
 * (in `unit`, the session's unless said), as their labels are.
 */
function areaPx2(s: DraftSession, shape: AreaShape, unit: Unit = s.unit): number {
  const k = pxPerMm(s.width);
  return shape.circle ? shape.px2 : tidyArea(shape.corners, lengthToPx(draftStep(unit, s.scaleN, k), unit, s.scaleN, k));
}

/** How far into a shape to look for it from an area label placed just outside it (placeArea). */
const AREA_PROBE_PX = [3, 8, 16, 32];

/**
 * The area labels already in the note, each matched to its shape: found from the label's middle,
 * or back across the gap from a label placed just outside a small shape, and whose area reads as
 * the label does, in the label's units. Each joins the session as an area label standing for the
 * note's (area.page, at `a` the point its shape was found from), so Convert, Dim and lines drawn
 * change it as they do the session's, and Done rewrites it if they did. One whose shape isn't
 * found, or whose shape's area reads otherwise now, is left alone.
 */
function findPageAreas(s: DraftSession, texts: PageText[]) {
  const world = areaWorld(s);
  const k = pxPerMm(s.width);
  for (const t of texts) {
    const kind = t.label ? null : areaKind(t.text);
    if (!kind) {
      continue;
    }
    const r = t.rect;
    const cx = Math.round((r.left + r.right) / 2);
    const cy = Math.round((r.top + r.bottom) / 2);
    const probes = [
      {x: cx, y: cy},
      ...AREA_PROBE_PX.flatMap(d => [
        {x: cx, y: r.top - LABEL_GAP_PX - d}, // a label below its shape
        {x: cx, y: r.bottom + LABEL_GAP_PX + d}, // above
        {x: r.left - LABEL_GAP_PX - d, y: cy}, // right of it
        {x: r.right + LABEL_GAP_PX + d, y: cy}, // left
      ]),
    ];
    for (const q of probes) {
      const shape = shapeAt(world.segs, world.circles, q);
      const metric = kind === 'metric';
      const px2 = shape ? areaPx2(s, shape, metric ? 'mm' : 'ftin') : 0;
      if (shape && areaText(px2, metric, s.scaleN, k) === t.text) {
        s.drawn.push({id: s.nextId++, a: q, b: q, value: 0, tool: 'area', ink: [], label: t.text, box: {rect: t.rect, align: t.align, side: 'above'}, marks: [], page: -1, pageCircle: -1, area: {px2, centre: shape.centre, page: t}});
        break;
      }
    }
  }
}

/** A label box for `text` centred on `q`. */
function centredBox(q: Point, text: string): Rect {
  const w = labelWidth(text);
  const left = Math.round(q.x - w / 2);
  const top = Math.round(q.y - LABEL_H / 2);
  return {left, top, right: left + w, bottom: top + LABEL_H};
}

/**
 * Where a shape's area label goes, centred: inside it at its middle if that's clear, else the
 * roomiest clear spot (labels.ts labelPoints); if none is, just outside it, below, above, right or
 * left, where that's clear; else at its middle, unclear. Null if no spot is on the drawing area.
 */
function placeArea(s: DraftSession, shape: AreaShape, text: string): {at: Point; clear: boolean} | null {
  const w = labelWidth(text);
  const corners = (r: Rect) => [
    {x: r.left, y: r.top},
    {x: r.right, y: r.top},
    {x: r.right, y: r.bottom},
    {x: r.left, y: r.bottom},
  ];
  const within = (r: Rect) => corners(r).every(q => (shape.circle ? distance(q, shape.circle.c) < shape.circle.r : insideRing(q, shape.corners)));
  const isClear = clearOf(s.marks, s.taken.map(r => grow(r, LABEL_GAP_PX)));
  const spots = labelPoints(shape);
  const xs = shape.circle ? [shape.circle.c.x - shape.circle.r, shape.circle.c.x + shape.circle.r] : shape.corners.map(q => q.x);
  const ys = shape.circle ? [shape.circle.c.y - shape.circle.r, shape.circle.c.y + shape.circle.r] : shape.corners.map(q => q.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [cx, cy] = [Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)];
  const gap = LABEL_GAP_PX + LABEL_H / 2;
  const outside = [
    {x: cx, y: Math.round(y1 + gap)},
    {x: cx, y: Math.round(y0 - gap)},
    {x: Math.round(x1 + LABEL_GAP_PX + w / 2), y: cy},
    {x: Math.round(x0 - LABEL_GAP_PX - w / 2), y: cy},
  ];
  const fits = (q: Point) => onArea(centredBox(q, text));
  const inside = spots.find(q => fits(q) && within(centredBox(q, text)) && isClear(centredBox(q, text)));
  const out = inside ? undefined : outside.find(q => fits(q) && isClear(centredBox(q, text)));
  const at = inside || out || spots.find(fits);
  return at ? {at, clear: !!(inside || out)} : null;
}

/**
 * The session's labels that new ink (`fresh`) runs through, but area labels (refreshAreas): their
 * spots are freed, before the new ink is labelled, so its labels go where they would on clear
 * paper and these move instead (clearCrossed). Call before the new lines join the session.
 */
function freeCrossed(s: DraftSession, fresh: Seg[]): DraftLine[] {
  const crossed = s.drawn.filter(L => !L.area && L.label && L.box && fresh.some(m => inkHits(m, (L.box as LabelBox).rect)));
  crossed.forEach(L => untake(s, (L.box as LabelBox).rect));
  return crossed;
}

/**
 * The labels freeCrossed freed, each placed again clear of the new ink and its labels, on the side
 * it had (a circle's on a new leader). Each line is replaced by a copy with its new spot, so the
 * change's Undo step takes the move back too. Returns the old lines and their copies.
 */
function clearCrossed(s: DraftSession, crossed: DraftLine[]): {added: DraftLine[]; removed: DraftLine[]} {
  const added: DraftLine[] = [];
  const removed: DraftLine[] = [];
  for (const L of crossed) {
    const N: DraftLine = {...L, marks: [...L.marks]};
    forget(s, L);
    s.drawn.push(N);
    s.marks.push(...N.marks);
    labelLine(s, N, N.label as string, (N.box as LabelBox).side);
    removed.push(L);
    added.push(N);
  }
  return {added, removed};
}

/**
 * After a change that added ink `fresh`, its own lines labelled: the labels it crosses (`crossed`,
 * from freeCrossed) move (clearCrossed), and area labels follow their shapes (refreshAreas), those
 * in `again` placed again whatever. For its step.
 */
function settleLabels(s: DraftSession, fresh: Seg[], crossed: DraftLine[], again?: Set<DraftLine>): {added: DraftLine[]; removed: DraftLine[]; ms: number} {
  const t = Date.now();
  const moved = clearCrossed(s, crossed);
  const areas = refreshAreas(s, fresh, again);
  return {added: [...moved.added, ...areas.added], removed: [...moved.removed, ...areas.removed], ms: Date.now() - t};
}

/** What settleLabels changed, for the log: labels moved, areas' new text, and how long it took. */
const settledLog = (x: {added: DraftLine[]; ms: number}) => ({
  moved: x.added.filter(L => !L.area).map(L => L.label),
  areas: x.added.filter(L => L.area).map(L => L.label),
  ms: x.ms,
});

/**
 * After a change, the session's area labels (the note's too, findPageAreas) whose shape it changed,
 * or that ink it added (`fresh`) runs through: each finds its shape again, from the point it was
 * found from (`a`), else the shape's old middle, and if the area's text (in its own units) changed
 * or its label is crossed (or it's in `again`: carried or copied with its shape to a spot that
 * isn't clear) it's replaced by one with the new text, placed again (placeArea).
 * Returns the old and new, for the change's Undo step (the view holds no area labels, so they
 * aren't sent to it). One whose shape is gone is left.
 */
function refreshAreas(s: DraftSession, fresh: Seg[] = [], again: Set<DraftLine> = new Set()): {added: DraftLine[]; removed: DraftLine[]} {
  const added: DraftLine[] = [];
  const removed: DraftLine[] = [];
  const old = s.drawn.filter(L => L.area && L.label && L.box);
  if (!old.length) {
    return {added, removed};
  }
  const world = areaWorld(s);
  const k = pxPerMm(s.width);
  for (const L of old) {
    const was = L.area as NonNullable<DraftLine['area']>;
    const byA = shapeAt(world.segs, world.circles, L.a);
    const shape = byA || shapeAt(world.segs, world.circles, was.centre);
    if (!shape) {
      continue;
    }
    // In the label's own units: one from the note, or from before Units changed, keeps them.
    const kind = areaKind(L.label);
    const metric = kind ? kind === 'metric' : s.unit === 'mm';
    const px2 = areaPx2(s, shape, metric ? 'mm' : 'ftin');
    const text = areaText(px2, metric, s.scaleN, k);
    const box = L.box as LabelBox;
    if (text === L.label && !fresh.some(m => inkHits(m, box.rect)) && !again.has(L)) {
      continue;
    }
    forget(s, L);
    // Placed again for its shape now (the old spot may be on its new sides), else kept where it was.
    const placed = placeArea(s, shape, text);
    const rect = placed ? centredBox(placed.at, text) : refitLabel(box.rect, box.align, text);
    // `a` stays a point the shape was found from: a label just outside a small shape may sit in another.
    const a = byA ? L.a : was.centre;
    const N: DraftLine = {...L, id: s.nextId++, a, b: a, label: text, box: {...box, rect}, marks: [], area: {...was, px2, centre: shape.centre}};
    s.drawn.push(N);
    s.taken.push((N.box as LabelBox).rect);
    removed.push(L);
    added.push(N);
  }
  return {added, removed};
}

/**
 * An Area tap (index.js listens for "ToScaleDraftArea"): the closed shape round it (area.ts) gets
 * its area as a label, "132.5 sq ft" or "12.27 m²", where placeArea puts it. It goes into the note at Done like a line's label, and is an Undo step
 * of its own (the view's, with nothing drawn). A shape that has one from this session is left.
 */
export async function onDraftArea(e: any) {
  const s = draft;
  const bar = store.get().draft;
  if (!s || !e || !bar || !bar.view || bar.card || bar.finalizing || editing) {
    return;
  }
  const p = {x: Number(e.x), y: Number(e.y)};
  const hint = (text: string) => DraftNative && DraftNative.hint(text, p.x, p.y);
  const world = areaWorld(s);
  const shape = shapeAt(world.segs, world.circles, p);
  if (!shape) {
    hint('Tap inside a closed shape');
    log('draft.area.miss', {p, lines: world.segs.length, circles: world.circles.length});
    return;
  }
  const k = pxPerMm(s.width);
  const px2 = areaPx2(s, shape);
  const near = (a: Point, b: Point) => distance(a, b) <= 2;
  if (s.drawn.some(L => L.area && near(L.area.centre, shape.centre) && Math.abs(L.area.px2 - px2) <= px2 * 0.005)) {
    hint('That already has its area');
    log('draft.area.again', {p});
    return;
  }
  const text = areaText(px2, s.unit === 'mm', s.scaleN, k);
  const placed = placeArea(s, shape, text);
  if (!placed || !DraftNative) {
    hint('No room for its area on the page');
    log('draft.area.noRoom', {p, text});
    return;
  }
  const id = s.nextId++;
  let done = false;
  try {
    done = !!(await DraftNative.edit({id, remove: [], add: [], cutPages: [], cutCircles: []}));
  } catch (err) {
    log('draft.area.failed', {error: String(err)});
  }
  if (!done || draft !== s) {
    hint("Couldn't add its area");
    return;
  }
  const {at, clear} = placed;
  const box: LabelBox = {rect: centredBox(at, text), align: 1, side: 'above'};
  // `a` is the tap, inside the shape, to find it again by (refreshAreas): the label may be outside it.
  const L: DraftLine = {id, a: p, b: p, value: 0, tool: 'area', ink: [], label: text, box, marks: [], page: -1, pageCircle: -1, area: {px2, centre: shape.centre}};
  s.drawn.push(L);
  s.taken.push(box.rect);
  s.steps.push({id, added: [L], removed: [], cutPages: [], cutCircles: []});
  showSession(s);
  log('draft.area', {id, p, text, px2: Math.round(px2), cornersPx2: Math.round(shape.px2), circle: !!shape.circle, corners: shape.corners.length, at, clear});
}

/**
 * The leaders already in the note of page circles an edit moves or resizes: each leader's lines
 * join the edit, moved so its tip stays where it was on the circle's edge (out along the same line
 * from the centre), and the circle's label is to move as much. Returns those shifts, by the
 * circle's dim.ts key, and the keys of the leader lines.
 */
function leaderMoves(s: DraftSession, edit: DimEdit): {shift: Map<string, Point>; keys: Set<string>} {
  const shift = new Map<string, Point>();
  const keys = new Set<string>();
  const cut = new Set(cutPages(s));
  for (const cc of edit.circles) {
    const w = dimWas(s, cc.key);
    const lead = w && w.circle >= 0 ? s.circleLeaders[w.circle] : undefined;
    if (!w || !lead || !lead.length || !w.r) {
      continue;
    }
    // Each leader line now: the page's, or what Dim left of it (a session line on that page line).
    const now = lead.map(n => {
      const L = cut.has(n) ? s.drawn.find(x => x.isLeader && x.page === n) : undefined;
      return L ? {key: `k${L.id}`, a: L.a, b: L.b} : cut.has(n) ? null : {key: `p${n}`, a: s.lines[n].start, b: s.lines[n].end};
    });
    if (now.some(x => !x)) {
      continue;
    }
    const lines = now as {key: string; a: Point; b: Point}[];
    const diag = lines[0];
    const tip = Math.abs(distance(diag.a, w.a) - w.r) <= Math.abs(distance(diag.b, w.a) - w.r) ? diag.a : diag.b;
    const u = {x: (tip.x - w.a.x) / w.r, y: (tip.y - w.a.y) / w.r};
    const d = {x: Math.round(cc.c.x + u.x * cc.r - tip.x), y: Math.round(cc.c.y + u.y * cc.r - tip.y)};
    shift.set(cc.key, d);
    for (const x of lines) {
      if (!edit.lines.some(c => c.key === x.key)) {
        edit.lines.push({key: x.key, a: {x: x.a.x + d.x, y: x.a.y + d.y}, b: {x: x.b.x + d.x, y: x.b.y + d.y}, how: 'moved'});
        keys.add(x.key);
      }
    }
  }
  return {shift, keys};
}

/** A page text box as a label box. */
const pageBox = (t: PageText): LabelBox => ({rect: t.rect, align: t.align, side: (t.align === 2 ? 'left' : t.align === 0 ? 'right' : 'above') as LabelSide});

const shiftRect = (r: Rect, d: Point): Rect => ({left: r.left + d.x, top: r.top + d.y, right: r.right + d.x, bottom: r.bottom + d.y});
const shiftSeg = (q: Seg, d: Point): Seg => ({start: {x: q.start.x + d.x, y: q.start.y + d.y}, end: {x: q.end.x + d.x, y: q.end.y + d.y}});
const mapSeg = (q: Seg, map: (p: Point) => Point): Seg => ({start: map(q.start), end: map(q.end)});
const onArea = (r: Rect) => r.left >= 0 && r.top >= 0 && r.right < TOOLBAR_LEFT && r.bottom < BAR_TOP;

/**
 * What one of a Dim's changes replaces: a line or circle of the session (`old`), or the page's line
 * `page` or circle `circle`; where it was, its pen, look and label, and the ink width the view
 * draws a page line or circle in once it's moved.
 */
type DimWas = {old?: DraftLine; page: number; circle: number; a: Point; b: Point; r?: number; pen: Pen; tool: DraftTool; label: string | null; box: LabelBox | null; shut?: Point; w: number};

function dimWas(s: DraftSession, key: string): DimWas | null {
  const n = Number(key.slice(1));
  if (key[0] === 'k') {
    const old = s.drawn.find(L => L.id === n);
    return old
      ? {
          old,
          page: old.page,
          circle: old.pageCircle,
          a: old.a,
          b: old.b,
          r: old.ink.length === 1 && old.ink[0].circle ? old.ink[0].circle.r : undefined,
          pen: old.ink.length ? old.ink[0].pen : s.pen,
          tool: old.tool,
          label: old.label,
          box: old.box,
          shut: old.shut,
          w: old.page >= 0 ? s.segW[old.page] || 0 : 0,
        }
      : null;
  }
  if (key[0] === 'p') {
    const ps = s.segs[n];
    return ps ? {page: n, circle: -1, a: ps.seg.start, b: ps.seg.end, pen: ps.pen, tool: 'line', label: ps.label ? ps.label.text : null, box: ps.label ? pageBox(ps.label) : null, w: s.segW[n] || 0} : null;
  }
  if (key[0] === 'c') {
    const pc = s.circles[n];
    const t = s.circleLabels[n];
    const pen: Pen = pc && pc.pen.width > 0 ? {type: pc.pen.type, width: pc.pen.width, color: pc.pen.color} : s.pen;
    return pc ? {page: -1, circle: n, a: pc.c, b: pc.c, r: pc.r, pen, tool: 'circle', label: t ? t.text : null, box: t ? pageBox(t) : null, w: Math.max(1, inkPx(pen.width))} : null;
  }
  return null;
}

/** A Dim's own part of its edit: the label tapped, what it reads now, and the length typed, in mm. */
type DimTyped = {t: DimTarget; text: string; typedMm: number};

/**
 * What else an applyDim does: a Select command's area labels (`carry`), which go with their shapes
 * where `place` puts them; new lines (`extra`, unlabelled, each in its pen: Corner's arc or
 * chamfer) and session lines taken out (`drop`: the arc or chamfer a corner made again replaces);
 * and with no Dim, what it is (`as`, a Select command by default) for the bar and the log.
 */
type DimMore = {
  carry?: DraftLine[];
  place?: Place;
  extra?: {a: Point; b: Point; pen: Pen}[];
  drop?: DraftLine[];
  as?: 'select' | 'extend' | 'corner';
};

/**
 * Puts a Dim, or with no `dim` a Select Move, Rotate or flip (0.14.0, 0.15.0), an Extend or a
 * Corner (0.16.0), into the session and Draft's view, as one Undo step: what it changes comes out (a page line or circle is painted over until Done changes it
 * in the note), and each comes back where it now goes, in its own pen and look (a dashed line
 * dashed afresh, a door with its swing). Labels: a line that only moved keeps its label, moved with
 * it (for a Move, only where that's clear; else placed again beside it); the label tapped (and a
 * polygon's) reads `dim.text`; a line that stretched reads its new length, in its label's kind,
 * worked from the typed length when it stretched alongside the line tapped, so a rectangle's sides
 * read alike (else tidied to whole steps as a line drawn is: tidyLength). A Select command's area
 * labels go with their shapes (a line it turns is labelled again). Returns the lines put in, or
 * null, with nothing changed, if the view refused it.
 */
async function applyDim(
  s: DraftSession,
  edit: DimEdit,
  leads: {shift: Map<string, Point>; keys: Set<string>},
  dim: DimTyped | null,
  more: DimMore = {},
): Promise<DraftLine[] | null> {
  const {carry = [], place = shiftBy({x: 0, y: 0}), extra = [], drop = [], as = 'select'} = more;
  const items: (LineChange | CircleChange)[] = [...edit.lines, ...edit.circles];
  const was = items.map(c => dimWas(s, c.key));
  if (was.some(w => !w)) {
    log('draft.dim.unknown', {keys: items.map(c => c.key)});
    return null;
  }
  const olds = was as DimWas[];
  const id = s.nextId++;
  const k = pxPerMm(s.width);
  const removed: DraftLine[] = [];
  const cutP: number[] = [];
  const cutC: number[] = [];
  for (const w of olds) {
    if (w.old) {
      forget(s, w.old);
      removed.push(w.old);
    } else if (w.page >= 0) {
      cutP.push(w.page);
      const ps = s.segs[w.page];
      if (ps && ps.label) {
        untake(s, ps.label.rect);
      }
    } else if (w.circle >= 0) {
      cutC.push(w.circle);
      const lb = s.circleLabels[w.circle];
      if (lb) {
        untake(s, lb.rect);
      }
    }
  }
  for (const L of drop) {
    forget(s, L);
    removed.push(L);
  }
  const dotPen = dashPen(s.pen);
  const added: DraftLine[] = [];
  const native: any[] = [];
  items.forEach((c, i) => {
    const w = olds[i];
    const nid = s.nextId++;
    let L: DraftLine;
    if ('a' in c) {
      const {a, b} = c;
      const dashed = w.tool === 'dashed';
      let dots: Seg[] = [];
      let shut: Point | undefined;
      if (w.tool === 'door' && w.shut && w.old) {
        if (c.how === 'moved') {
          // Dim's moves each go their own way; a Select command's all go where `place` puts them.
          const map = dim ? shiftBy({x: a.x - w.a.x, y: a.y - w.a.y}).map : place.map;
          shut = map(w.shut);
          dots = w.old.ink.slice(1).map(q => mapSeg(q.seg, map));
        } else {
          // The hinge stays; where it shuts scales about it, as the leaf did.
          const f = distance(a, b) / distance(w.a, w.b);
          const away = (v: number) => Math.sign(v) * Math.round(Math.abs(v));
          shut = {x: a.x + away((w.shut.x - w.a.x) * f), y: a.y + away((w.shut.y - w.a.y) * f)};
          dots = arcDots(a, b, shut);
        }
      }
      const dashes = dashed ? dashLayout(a, b) : [];
      const ink = dashed ? dashes.map(seg => ({seg, pen: dotPen})) : [{seg: {start: a, end: b}, pen: w.pen}, ...dots.map(seg => ({seg, pen: dotPen}))];
      const marks: Seg[] = [{start: a, end: b, w: dashed ? DASH_INK_PX : inkPx(w.pen.width)}, ...dots.map(q => ({...q, w: DASH_INK_PX}))];
      L = {id: nid, a, b, value: pxToLength(distance(a, b), s.unit, s.scaleN, k), tool: w.tool, ink, label: null, box: null, marks, page: w.page, pageCircle: -1, shut, isLeader: leads.keys.has(c.key) || (w.old && w.old.isLeader) || undefined};
      native.push({id: nid, from: w.old ? w.old.id : -1, x0: a.x, y0: a.y, x1: b.x, y1: b.y, dashes: dashed ? segsOf(dashes) : null, arc: dots.length ? segsOf(dots) : null, shut: shut ? [shut.x, shut.y] : null, page: w.page, w: w.page >= 0 ? w.w : 0});
    } else {
      const ink = [{seg: {start: c.c, end: c.c}, pen: w.pen, circle: {c: c.c, r: c.r}}];
      const marks = circleMarks(c.c, c.r, inkPx(w.pen.width));
      L = {id: nid, a: c.c, b: c.c, value: pxToLength(2 * c.r, s.unit, s.scaleN, k), tool: w.tool, ink, label: null, box: null, marks, page: -1, pageCircle: w.circle};
      native.push({id: nid, from: w.old ? w.old.id : -1, circ: [c.c.x, c.c.y, c.r], page: -1, w: w.old ? 0 : w.w});
    }
    s.marks.push(...L.marks);
    added.push(L);
  });
  for (const x of extra) {
    const nid = s.nextId++;
    const marks: Seg[] = [{start: x.a, end: x.b, w: inkPx(x.pen.width)}];
    const value = pxToLength(distance(x.a, x.b), s.unit, s.scaleN, k);
    added.push({id: nid, a: x.a, b: x.b, value, tool: 'corner', ink: [{seg: {start: x.a, end: x.b}, pen: x.pen}], label: null, box: null, marks, page: -1, pageCircle: -1});
    native.push({id: nid, from: -1, x0: x.a.x, y0: x.a.y, x1: x.b.x, y1: x.b.y, dashes: null, arc: null, shut: null, page: -1, w: ownW(s, x.pen)});
    s.marks.push(...marks);
  }
  // The area labels going with their shapes give up their spots first, for the lines' labels.
  carry.forEach(A => untake(s, (A.box as LabelBox).rect));
  // Labels once all the new ink is in the marks, so none sits on a line that just moved there;
  // others' labels it runs through give up their spots first.
  const crossed = freeCrossed(
    s,
    added.flatMap(L => L.marks),
  );
  const T = dim && edit.kind === 'line' ? items.findIndex(c => c.key === dim.t.key) : -1;
  const lenOf = (p: Point, q: Point) => distance(p, q);
  items.forEach((c, i) => {
    const w = olds[i];
    const L = added[i];
    if (!w.label) {
      return;
    }
    const lead = leads.shift.get(c.key);
    if (lead && w.box) {
      // A page circle's label on a leader in the note: it moves with the leader, its text set again.
      L.label = c.how === 'moved' || !dim ? w.label : dim.text;
      L.exact = c.how === 'moved' && w.old ? w.old.exact : undefined;
      L.box = {...w.box, rect: refitLabel(shiftRect(w.box.rect, lead), w.box.align, L.label)};
      s.taken.push(L.box.rect);
      return;
    }
    // Beside a line it keeps its place, moved as far, unless a Select command turned the line; a
    // circle's label (by its leader) moves as far as the centre did.
    if (c.how === 'moved' && w.box && (dim || place.by || !('a' in c))) {
      const d = {x: L.a.x - w.a.x, y: L.a.y - w.a.y};
      const rect = shiftRect(w.box.rect, d);
      // A Move's labels keep their places beside their lines only where that's clear.
      if (onArea(rect) && (dim || clearOf(s.marks, s.taken.map(r => grow(r, LABEL_GAP_PX)))(rect))) {
        L.label = w.label;
        L.exact = w.old && w.old.exact;
        L.box = {...w.box, rect};
        s.taken.push(rect);
        if (w.old && w.old.leader) {
          L.leader = w.old.leader.map(q => ({...shiftSeg(q, d), w: DASH_INK_PX}));
          L.marks.push(...L.leader);
          s.marks.push(...L.leader);
        }
        return;
      }
    }
    if (c.how !== 'stretched') {
      // A turned line's label goes on the side it turned to (sideAfter).
      const side = !w.box ? undefined : dim || place.by ? w.box.side : sideAfter(w.box.rect, place, L.a, L.b);
      labelLine(s, L, c.how === 'moved' || !dim ? w.label : dim.text, side);
      return;
    }
    // Stretched (by a Dim, an Extend or a Corner): it reads its new length. Alongside the line a
    // Dim tapped and by as much, it changed by what the typed length did.
    let along = false;
    if (dim && T >= 0 && i !== T && 'a' in c) {
      const tw = olds[T];
      const tc = items[T] as LineChange;
      const tl = lenOf(tw.a, tw.b);
      const zl = lenOf(w.a, w.b);
      const cross = Math.abs(((tw.b.x - tw.a.x) * (w.b.y - w.a.y) - (tw.b.y - tw.a.y) * (w.b.x - w.a.x)) / (tl * zl));
      along = cross < 0.02 && Math.abs(lenOf(c.a, c.b) - zl - (lenOf(tc.a, tc.b) - tl)) <= 1.5;
    }
    const circle = w.label.startsWith('Ø');
    const parsed = parseLabel(circle ? w.label.slice(1) : w.label);
    const kind: LabelKind = parsed ? parsed.kind : s.unit === 'mm' ? 'mm' : 'ftin';
    const u: Unit = kind === 'mm' ? 'mm' : 'ftin';
    const stepPx = lengthToPx(draftStep(u, s.scaleN, k), u, s.scaleN, k);
    // An Extend's or a Corner's line reads its label changed by as much as the line did: one read
    // back from the note a pixel or two long, 17mm, cut 3 mm reads 14mm, not 14.14mm.
    const by = parsed && !dim && 'a' in c ? (parsed.mm / s.scaleN) * k + lenOf(c.a, c.b) - lenOf(w.a, w.b) : undefined;
    const px = 'a' in c ? tidyLength(c.a, c.b, stepPx, by) : 2 * c.r;
    const mm = parsed && along && dim ? parsed.mm + dim.typedMm - dim.t.mm : (px / k) * s.scaleN;
    const now = labelText(fromMm(mm, kind === 'mm' ? 'mm' : 'ftin'), kind);
    labelLine(s, L, circle ? `Ø${now}` : now, w.box ? w.box.side : undefined);
  });
  const done = DraftNative ? await DraftNative.edit({id, remove: removed.map(L => L.id), cutPages: cutP, cutCircles: cutC, add: native}).catch(() => false) : false;
  if (!done) {
    added.forEach(L => forget(s, L));
    removed.forEach(L => restore(s, L));
    retake(s, cutP, cutC);
    crossed.forEach(L => s.taken.push((L.box as LabelBox).rect));
    carry.forEach(A => s.taken.push((A.box as LabelBox).rect));
    log(dim ? 'draft.dim.refused' : as === 'select' ? 'draft.select.refused' : `draft.${as}.refused`, {id, keys: items.map(c => c.key)});
    return null;
  }
  s.drawn.push(...added);
  // A Select command's area labels: with their shapes (none is in the view: JS draws its labels).
  // Settling places them again where that spot isn't clear (a label of the shape's went there), and
  // always for a turn: turned with its shape, one just outside a small shape would end up a box's
  // width away, too far for Draft to find it by its shape again (findPageAreas).
  const again = new Set<DraftLine>();
  const carried = carry.map(A => {
    const box = A.box as LabelBox;
    const area = A.area as NonNullable<DraftLine['area']>;
    forget(s, A);
    const rect = placeRect(box.rect, place);
    const N: DraftLine = {...A, id: s.nextId++, a: place.map(A.a), b: place.map(A.b), box: {...box, rect}, area: {...area, centre: place.map(area.centre)}};
    if (!place.by || !clearOf(s.marks, s.taken.map(r => grow(r, LABEL_GAP_PX)))(rect)) {
      again.add(N);
    }
    s.drawn.push(N);
    s.taken.push((N.box as LabelBox).rect);
    return N;
  });
  // The step first, so the page lines and circles it took out are out of the shapes areas are found in.
  const step: DraftStep = {
    id,
    added: [...added, ...carried],
    removed: [...removed, ...carry],
    cutPages: cutP,
    cutCircles: cutC,
    dim: dim ? true : undefined,
    moved: !dim && as === 'select' ? true : undefined,
    extended: !dim && as === 'extend' ? true : undefined,
    corner: !dim && as === 'corner' ? true : undefined,
  };
  s.steps.push(step);
  const settled = settleLabels(
    s,
    added.flatMap(L => L.marks),
    crossed,
    again,
  );
  addSettled(step, settled);
  s.version++;
  showSession(s);
  buildSticker(s);
  log(dim ? 'draft.dim' : as === 'select' ? 'draft.select.move' : `draft.${as}`, {
    id,
    target: dim ? dim.t.key : undefined,
    from: dim ? dim.t.text : undefined,
    to: dim ? dim.text : undefined,
    by: dim || as !== 'select' ? undefined : place.by,
    kind: edit.kind,
    changes: items.map((c, i) => ({key: c.key, how: c.how, id: added[i].id, ...('a' in c ? {a: c.a, b: c.b} : {c: c.c, r: c.r}), label: added[i].label})),
    added: extra.length ? added.slice(items.length).map(L => [L.a.x, L.a.y, L.b.x, L.b.y]) : undefined,
    dropped: drop.length ? drop.map(L => L.id) : undefined,
    areas: carried.map(L => L.label),
    cutPages: cutP,
    cutCircles: cutC,
    settled: settledLog(settled),
  });
  return added;
}

/**
 * Done, for a page circle Dim changed: lasso it (selectCircle) and set its centre and radius to K's
 * (setCircle: an editor edit, so one note Undo puts it back), then rewrite its label for K where K's
 * was placed. False if it can't be found or changed: then it stays as it was. A label that can't be
 * rewritten counts as failed on its own. What the page reads back is logged.
 */
async function moveCircle(s: DraftSession, K: DraftLine): Promise<boolean> {
  const pc = s.circles[K.pageCircle];
  const c = K.ink.length ? K.ink[0].circle : undefined;
  if (!pc || !c) {
    return false;
  }
  const g = await selectCircle(pc.c, pc.r);
  const done = !!g && (await setCircle(g, pc.r, c.c, c.r));
  let label: boolean | undefined;
  const old = s.circleLabels[K.pageCircle];
  if (done && old && K.label && K.box) {
    label = await rewriteLabel({num: -1, text: old.text, rect: old.rect}, K.label, K.box, s.marks);
    if (!label) {
      s.failed++;
    }
  }
  const after = done ? await circlesNear(s.path, s.page, c.c) : [];
  log('draft.circle.move', {from: {c: pc.c, r: pc.r}, to: {c: c.c, r: c.r}, selected: !!g, done, label, after});
  return done;
}

/** The bar's counts, the labels Draft's view draws, and whether the card may change the scale. */
function showSession(s: DraftSession) {
  const bar = store.get().draft;
  if (bar && store.get().mode === 'draft' && draft === s) {
    const labels: DraftLabel[] = s.drawn.flatMap(L => (L.label && L.box && !asOnPage(L) ? [{id: L.id, text: L.label, ...L.box.rect, align: L.box.align, leader: L.leader ? segsOf(L.leader) : undefined}] : []));
    // The old labels of page lines Trim cut or Dim changed, and of page circles Dim changed, painted
    // over until Done rewrites them.
    const old = [
      ...cutPages(s).map(n => s.segs[n] && (s.segs[n] as PageSeg).label),
      ...cutCircles(s).map(n => s.circleLabels[n]),
      ...s.drawn.filter(L => L.area && L.area.page && !asOnPage(L)).map(L => (L.area as NonNullable<DraftLine['area']>).page),
    ];
    const masks: DraftLabel[] = old.flatMap(t => (t ? [{id: -1, text: t.text, ...t.rect, align: t.align}] : []));
    const trims = s.steps.filter(x => x.trim).length;
    const dims = s.steps.filter(x => x.dim).length;
    const moves = s.steps.filter(x => x.moved).length;
    const extended = s.steps.filter(x => x.extended).length;
    const corners = s.steps.filter(x => x.corner).length;
    const areas = s.drawn.filter(L => L.area && !asOnPage(L)).length;
    const mine = s.drawn.filter(L => L.page < 0 && L.pageCircle < 0 && !L.area);
    const circles = mine.filter(L => L.ink.length === 1 && L.ink[0].circle).length;
    store.set({draft: {...bar, lines: mine.length - circles, circles, trims, dims, moves, extended, corners, areas, failed: s.failed, labels, masks, scaleLock: scaleLock(s)}});
  }
}

/**
 * The session's lines the sticker holds: all but the pieces page lines become (keepers), the
 * circles page circles become (Done changes those in place), and any of page lines `skip` (whose
 * move failed at Done).
 */
function stickerLines(s: DraftSession, skip: Set<number> = new Set()): DraftLine[] {
  const keep = new Set(keepers(s).values());
  return s.drawn.filter(L => !keep.has(L) && L.pageCircle < 0 && !skip.has(L.page) && !(L.area && L.area.page));
}

/**
 * The sticker's ink: stickerLines' lines, dashes, dots and leaders; and the new leaders of page
 * circles Dim changed (Done changes the circles in place, but a leader is new), but those in
 * `skipCircles` (whose change failed at Done).
 */
const sessionInk = (s: DraftSession, skip?: Set<number>, skipCircles: Set<number> = new Set()): Ink[] => [
  ...stickerLines(s, skip).flatMap(L => inkOf(s, L)),
  ...s.drawn.filter(L => L.pageCircle >= 0 && !skipCircles.has(L.pageCircle)).flatMap(L => leaderInk(s, L)),
];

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
 * At Done: the session into the note. First the page lines Trim cut or Dim changed, while the page is
 * as Draft read it: each moved to its longest piece (moveLine); and the page circles Dim changed
 * (moveCircle). Then the page's scale note, if it has none or the
 * card changed it; each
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
  const lines = s.drawn.filter(L => !asOnPage(L));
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
    // Page circles Dim changed: each changed in place, while the page is still as Draft read it.
    const rings = s.drawn.filter(L => L.pageCircle >= 0);
    const skipCircles = new Set<number>();
    if (rings.length) {
      const t0 = Date.now();
      let moved = 0;
      for (const K of rings) {
        if (await moveCircle(s, K)) {
          moved++;
        } else {
          skipCircles.add(K.pageCircle);
          s.failed++;
        }
      }
      info.circlesMoved = moved;
      info.circleMs = Date.now() - t0;
    }
    // Labels already in the note: area labels Convert, a Dim or a line changed, rewritten where
    // they were placed again; and line labels the session's ink runs through, moved clear of it.
    const t2 = Date.now();
    const reworded = await rewritePageAreas(s);
    const uncrossed = await moveCrossedLabels(s);
    if (reworded.done + reworded.failed + uncrossed.done + uncrossed.failed) {
      Object.assign(info, {areasRewritten: reworded.done, labelsMoved: uncrossed.done, rewriteMs: Date.now() - t2});
      s.failed += reworded.failed + uncrossed.failed;
    }
    // The scale note: written on a page that has none, rewritten if the card changed an empty
    // page's scale (Matt, 2026-12-06: at Done, and only if something was drawn).
    if (!s.note || s.note.scaleN !== s.scaleN) {
      info.noted = s.note ? await rewriteScaleNote(s.note.rect, s.scaleN) : await insertScaleNote(s.scaleN);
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
    // Each line's ink, then the new leaders of the page circles Done changed.
    const groups = [...inkLines.map(L => inkOf(s, L)), ...rings.filter(L => !skipCircles.has(L.pageCircle)).map(L => leaderInk(s, L))].filter(g => g.length);
    const ink = groups.flat();
    if (ink.length) {
      const prebuilt = !skip.size && !skipCircles.size && s.built && s.built.version === s.version && s.built.path ? {path: s.built.path, info: s.built.info} : null;
      info.prebuilt = !!prebuilt;
      const made = prebuilt || (await makeSticker(ink, s.page));
      Object.assign(info, made.info);
      info.result = made.path ? await placeSticker(made.path, inkPoints(ink), waitMs, info) : 'none';
      if (info.result === 'none') {
        // Line by line; after a refusal the rest of that line is skipped, and it counts as failed.
        info.written = 0;
        for (const g of groups) {
          for (const item of g) {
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
 * Done, for the note's area labels the session changed (findPageAreas, asOnPage): each rewritten
 * with its new text where it was placed again (an Undo step each in the note).
 */
async function rewritePageAreas(s: DraftSession): Promise<{done: number; failed: number}> {
  let done = 0;
  let failed = 0;
  for (const L of s.drawn) {
    const t = L.area && L.area.page;
    if (t && !asOnPage(L) && L.label && L.box) {
      if (await rewriteLabel({num: 0, text: t.text, rect: t.rect}, L.label, L.box, s.marks)) {
        done++;
      } else {
        failed++;
      }
    }
  }
  return {done, failed};
}

/**
 * Done, for the labels of page lines that the session's ink runs through (not those of lines Trim
 * or Dim took out: their pieces' labels are written instead): each moved beside its line where it's
 * clear of everything, keeping its side if it can (an Undo step each in the note). One with nowhere
 * clear stays.
 */
async function moveCrossedLabels(s: DraftSession): Promise<{done: number; failed: number}> {
  let done = 0;
  let failed = 0;
  const fresh = s.drawn.flatMap(L => L.marks);
  const cut = new Set(cutPages(s));
  for (let n = 0; n < s.segs.length; n++) {
    const ps = s.segs[n];
    const t = ps && ps.label;
    if (!ps || !t || cut.has(n) || !fresh.some(m => inkHits(m, t.rect))) {
      continue;
    }
    const isClear = clearOf(
      s.marks,
      s.taken.filter(r => r !== t.rect).map(r => grow(r, LABEL_GAP_PX)),
    );
    const spot = spotFor(ps.seg, t.text, isClear, s.marks, pageBox(t).side);
    if (!spot.clear) {
      log('draft.label.crossed', {text: t.text, rect: t.rect, moved: false});
      continue;
    }
    if (await rewriteLabel({num: 0, text: t.text, rect: t.rect}, t.text, spot.box, s.marks)) {
      untake(s, t.rect);
      s.taken.push(spot.box.rect);
      done++;
    } else {
      failed++;
    }
  }
  return {done, failed};
}

// ---------- Select (0.14.0) ----------

/**
 * What Select can take, by dim.ts key: the session's lines, circles and doors (not area labels, nor
 * what's left of a page circle's leader), the page's lines and circles nothing took out (a page
 * circle's leader goes with its circle), and the page's dashed lines and door leaves (`f`).
 */
function selectables(s: DraftSession): Pickable[] {
  const out: Pickable[] = [];
  for (const L of s.drawn) {
    if (L.area || L.isLeader) {
      continue;
    }
    const c = L.ink.length === 1 ? L.ink[0].circle : undefined;
    const dots = L.tool === 'door' ? L.ink.slice(1).map(q => ({a: q.seg.start, b: q.seg.end})) : [];
    out.push({key: `k${L.id}`, segs: c ? [] : [{a: L.a, b: L.b}, ...dots], circles: c ? [{c: c.c, r: c.r}] : [], label: L.box ? L.box.rect : null});
  }
  const cut = new Set(cutPages(s));
  const leaders = new Set(s.circleLeaders.flat());
  s.lines.forEach((l, n) => {
    if (!cut.has(n) && !leaders.has(n)) {
      const ps = s.segs[n];
      const t = ps ? ps.label : s.fixedLabels[n];
      out.push({key: ps ? `p${n}` : `f${n}`, segs: [{a: l.start, b: l.end}], circles: [], label: t ? t.rect : null});
    }
  });
  const cutC = new Set(cutCircles(s));
  s.circles.forEach((c, n) => {
    const t = s.circleLabels[n];
    if (!cutC.has(n)) {
      out.push({key: `c${n}`, segs: [], circles: [{c: c.c, r: c.r}], label: t ? t.rect : null});
    }
  });
  return out;
}

type SelInk = {segs: {a: Point; b: Point}[]; circles: {c: Point; r: number}[]; leaders: {a: Point; b: Point}[]};

/** The selection's lines and circles as they are now, and its circles' leaders. */
function selInk(s: DraftSession, keys: string[]): SelInk {
  const out: SelInk = {segs: [], circles: [], leaders: []};
  const cut = new Set(cutPages(s));
  for (const key of keys) {
    const n = Number(key.slice(1));
    if (key[0] === 'k') {
      const L = s.drawn.find(x => x.id === n);
      const c = L && L.ink.length === 1 ? L.ink[0].circle : undefined;
      if (L && c) {
        out.circles.push({c: c.c, r: c.r});
      } else if (L) {
        out.segs.push({a: L.a, b: L.b});
      }
      if (L && L.leader) {
        out.leaders.push(...L.leader.map(q => ({a: q.start, b: q.end})));
      }
    } else if (key[0] === 'p' || key[0] === 'f') {
      const l = s.lines[n];
      if (l) {
        out.segs.push({a: l.start, b: l.end});
      }
    } else if (key[0] === 'c') {
      const c = s.circles[n];
      if (c) {
        out.circles.push({c: c.c, r: c.r});
        for (const m of s.circleLeaders[n] || []) {
          const L = cut.has(m) ? s.drawn.find(x => x.isLeader && x.page === m) : undefined;
          const l = L ? {start: L.a, end: L.b} : cut.has(m) ? null : s.lines[m];
          if (l) {
            out.leaders.push({a: l.start, b: l.end});
          }
        }
      }
    }
  }
  return out;
}

/**
 * The selection for the bar and Draft's view (which frames it, and drags its ghost): what's still
 * there of it, and the command the next drag carries out (`command`; by default the one armed now).
 */
function showSelection(s: DraftSession, command?: SelectCommand | null) {
  const bar = store.get().draft;
  if (!bar || store.get().mode !== 'draft' || draft !== s) {
    return;
  }
  const there = new Set(selectables(s).map(x => x.key));
  s.sel = s.sel.filter(k => there.has(k));
  const ink = selInk(s, s.sel);
  const now = command === undefined ? bar.sel.command : command;
  store.set({
    draft: {
      ...bar,
      sel: {
        count: s.sel.length,
        segs: [...ink.segs, ...ink.leaders].flatMap(q => [q.a.x, q.a.y, q.b.x, q.b.y]),
        circles: ink.circles.flatMap(c => [c.c.x, c.c.y, c.r]),
        command: s.sel.length ? now : null,
      },
    },
  });
}

/**
 * The session's area labels (the note's too) whose shapes are made of the selection's lines and
 * circles (select.ts shapeWithin): they go with it.
 */
function selAreas(s: DraftSession, ink: SelInk): DraftLine[] {
  const world = areaWorld(s);
  return s.drawn.filter(L => {
    if (!L.area || !L.label || !L.box) {
      return false;
    }
    const shape = shapeAt(world.segs, world.circles, L.a) || shapeAt(world.segs, world.circles, L.area.centre);
    return !!shape && shapeWithin(shape, ink.segs, ink.circles);
  });
}

/** A pen's ink width for Draft's view: 0 for the note's pen (the view draws that itself). */
const ownW = (s: DraftSession, pen: Pen): number => (pen.type === s.pen.type && pen.width === s.pen.width && pen.color === s.pen.color ? 0 : Math.max(1, inkPx(pen.width)));

/**
 * What a copy is made from: as dimWas, and for a page dashed line or door leaf (`f`), its line in
 * the dash pen, or its leaf in the door pen with its hinge first and where it shuts.
 */
function copyWas(s: DraftSession, key: string): DimWas | null {
  if (key[0] !== 'f') {
    return dimWas(s, key);
  }
  const n = Number(key.slice(1));
  const l = s.lines[n];
  if (!l) {
    return null;
  }
  const shut = s.doorShut[n];
  const t = s.fixedLabels[n];
  const label = t ? t.text : null;
  const box = t ? pageBox(t) : null;
  if (shut) {
    const len = distance(l.start, l.end);
    const startHinge = Math.abs(distance(l.start, shut) - len) <= Math.abs(distance(l.end, shut) - len);
    const [a, b] = startHinge ? [l.start, l.end] : [l.end, l.start];
    return {page: -1, circle: -1, a, b, pen: leafPen(s.pen), tool: 'door', label, box, shut, w: 0};
  }
  return {page: -1, circle: -1, a: l.start, b: l.end, pen: dashPen(s.pen), tool: 'dashed', label, box, w: 0};
}

/** Where a hint about the selection goes: by its first line or circle. */
function selPoint(ink: SelInk): Point {
  return ink.segs.length ? ink.segs[0].a : ink.circles.length ? ink.circles[0].c : {x: TOOLBAR_LEFT / 2, y: BAR_TOP - 60};
}

/**
 * Select's Move (0.14.0), Rotate and Mirror's flip (0.15.0): the selection, with its labels, leaders
 * and area labels, goes where `place` puts it, as one Undo step (applyDim). Page lines and circles
 * change in the note at Done; its dashed lines and doors can't (`fixed` says so). The selection
 * stays on what moved. Returns why it can't, or null.
 */
async function placeSelection(s: DraftSession, place: Place, fixed: string): Promise<string | null> {
  if (s.sel.some(k => k[0] === 'f')) {
    return fixed;
  }
  const edit: DimEdit = {kind: 'line', lines: [], circles: []};
  for (const key of s.sel) {
    const w = dimWas(s, key);
    if (!w) {
      return "Couldn't change the drawing";
    }
    if (w.r !== undefined) {
      edit.circles.push({key, c: place.map(w.a), r: w.r, how: 'moved'});
    } else {
      edit.lines.push({key, a: place.map(w.a), b: place.map(w.b), how: 'moved'});
    }
  }
  const leads = leaderMoves(s, edit);
  if (!editFits(edit, TOOLBAR_LEFT, BAR_TOP)) {
    return "That won't fit on the page";
  }
  const carry = selAreas(s, selInk(s, s.sel)).filter(A => onArea(placeRect((A.box as LabelBox).rect, place)));
  const added = await applyDim(s, edit, leads, null, {carry, place});
  if (!added) {
    return "Couldn't change the drawing";
  }
  s.sel = added.filter(L => !L.isLeader).map(L => `k${L.id}`);
  return null;
}

/** Whether a copy of what `olds` are, where `q` puts it, fits on the page. */
function copyFits(olds: DimWas[], q: Place): boolean {
  const fits: DimEdit = {
    kind: 'line',
    lines: olds.filter(w => w.r === undefined).map(w => ({key: '', a: q.map(w.a), b: q.map(w.b), how: 'moved' as const})),
    circles: olds.filter(w => w.r !== undefined).map(w => ({key: '', c: q.map(w.a), r: w.r as number, how: 'moved' as const})),
  };
  return editFits(fits, TOOLBAR_LEFT, BAR_TOP);
}

/** What the selection's copies are made from (copyWas), or null if any of it is gone. */
function selWas(s: DraftSession): DimWas[] | null {
  const was = s.sel.map(key => copyWas(s, key));
  return was.some(w => !w) ? null : (was as DimWas[]);
}

/**
 * Select's Copy, Array's copies and Mirror's mirrored copy: a copy of the selection where each of
 * `places` puts it, all as one Undo step: each line or circle in its own pen and look, a page one as
 * a new line of the session. With Labels on, each copy is labelled as its original is (beside it as
 * there, where that's clear and the copy isn't turned), and the area labels of shapes the selection
 * makes are copied too. The selection stays on the originals, for the next copy. Returns why it
 * can't, or null.
 */
async function copySelection(s: DraftSession, places: Place[], kind: 'copy' | 'array' | 'mirror' = 'copy'): Promise<string | null> {
  const olds = selWas(s);
  if (!olds || !places.length) {
    return "Couldn't change the drawing";
  }
  if (!places.every(q => copyFits(olds, q))) {
    return "That won't fit on the page";
  }
  const labels = getSettings().draftLabels;
  const areas = labels ? selAreas(s, selInk(s, s.sel)) : [];
  const k = pxPerMm(s.width);
  const id = s.nextId++;
  const dotPen = dashPen(s.pen);
  const added: DraftLine[] = [];
  // Each copy's original and where it went, by its place in `added`.
  const from: {w: DimWas; q: Place}[] = [];
  const native: any[] = [];
  for (const q of places) {
    for (const w of olds) {
      from.push({w, q});
      copyOne(s, w, q, k, dotPen, added, native);
    }
  }
  added.forEach(L => s.marks.push(...L.marks));
  const crossed = freeCrossed(
    s,
    added.flatMap(L => L.marks),
  );
  if (labels) {
    from.forEach(({w, q}, i) => {
      const L = added[i];
      if (!w.label || !w.box) {
        return;
      }
      // Beside a line it keeps its place, moved as far, unless the copy is turned (a mirrored
      // copy's goes on the side it turned to: sideAfter); a circle's label (by its leader) moves
      // as far as the centre did.
      const d = q.by || (w.r !== undefined ? {x: L.a.x - w.a.x, y: L.a.y - w.a.y} : null);
      const rect = d ? shiftRect(w.box.rect, d) : null;
      if (d && rect && onArea(rect) && clearOf(s.marks, s.taken.map(r => grow(r, LABEL_GAP_PX)))(rect)) {
        L.label = w.label;
        L.exact = w.old && w.old.exact;
        L.box = {...w.box, rect};
        s.taken.push(rect);
        // A page circle's leader is the note's lines (or what a Dim made of them); a session circle's is its own.
        const lead = w.circle >= 0 ? selInk(s, [`c${w.circle}`]).leaders.map(g => ({start: g.a, end: g.b})) : w.old ? w.old.leader : undefined;
        if (lead && lead.length) {
          L.leader = lead.map(g => ({...shiftSeg(g, d), w: DASH_INK_PX}));
          L.marks.push(...L.leader);
          s.marks.push(...L.leader);
        }
        return;
      }
      labelLine(s, L, w.label, q.by ? w.box.side : sideAfter(w.box.rect, q, L.a, L.b));
    });
  }
  const done = DraftNative ? await DraftNative.edit({id, remove: [], cutPages: [], cutCircles: [], add: native}).catch(() => false) : false;
  if (!done) {
    added.forEach(L => forget(s, L));
    crossed.forEach(L => s.taken.push((L.box as LabelBox).rect));
    log('draft.select.refused', {id, [kind]: s.sel});
    return "Couldn't change the drawing";
  }
  s.drawn.push(...added);
  // Area labels of shapes the selection makes, copied with them; where that spot isn't clear, or
  // the copy is mirrored, settling places them again (as applyDim's carried ones).
  const copied: DraftLine[] = [];
  const again = new Set<DraftLine>();
  for (const q of places) {
    for (const A of areas) {
      const box = A.box as LabelBox;
      const area = A.area as NonNullable<DraftLine['area']>;
      const rect = placeRect(box.rect, q);
      if (!onArea(rect)) {
        continue;
      }
      const N: DraftLine = {...A, id: s.nextId++, a: q.map(A.a), b: q.map(A.b), box: {...box, rect}, marks: [], area: {px2: area.px2, centre: q.map(area.centre)}};
      if (!q.by || !clearOf(s.marks, s.taken.map(r => grow(r, LABEL_GAP_PX)))(rect)) {
        again.add(N);
      }
      s.drawn.push(N);
      s.taken.push(rect);
      copied.push(N);
    }
  }
  const step: DraftStep = {id, added: [...added, ...copied], removed: [], cutPages: [], cutCircles: []};
  s.steps.push(step);
  const settled = settleLabels(
    s,
    added.flatMap(L => L.marks),
    crossed,
    again,
  );
  addSettled(step, settled);
  s.version++;
  showSession(s);
  buildSticker(s);
  log(`draft.select.${kind}`, {
    id,
    by: places.map(p => p.by),
    from: s.sel,
    copies: added.map(L => ({id: L.id, a: L.a, b: L.b, tool: L.tool, label: L.label})),
    areas: copied.map(L => L.label),
    settled: settledLog(settled),
  });
  return null;
}

/**
 * One copy of what `w` is, where `q` puts it, in its own pen and look, unlabelled: into `added` for
 * the session and `native` for Draft's view, with a new id.
 */
function copyOne(s: DraftSession, w: DimWas, q: Place, k: number, dotPen: Pen, added: DraftLine[], native: any[]) {
  const nid = s.nextId++;
  if (w.r !== undefined) {
    const c = q.map(w.a);
    const ink = [{seg: {start: c, end: c}, pen: w.pen, circle: {c, r: w.r}}];
    added.push({id: nid, a: c, b: c, value: pxToLength(2 * w.r, s.unit, s.scaleN, k), tool: 'circle', ink, label: null, box: null, marks: circleMarks(c, w.r, inkPx(w.pen.width)), page: -1, pageCircle: -1});
    native.push({id: nid, circ: [c.x, c.y, w.r], page: -1, w: ownW(s, w.pen)});
    return;
  }
  const a = q.map(w.a);
  const b = q.map(w.b);
  const dashed = w.tool === 'dashed';
  const shut = w.shut ? q.map(w.shut) : undefined;
  const dots: Seg[] = w.tool !== 'door' || !shut ? [] : w.old ? w.old.ink.slice(1).map(g => mapSeg(g.seg, q.map)) : arcDots(a, b, shut);
  const dashes = dashed ? dashLayout(a, b) : [];
  const ink: Ink[] = dashed ? dashes.map(seg => ({seg, pen: dotPen})) : [{seg: {start: a, end: b}, pen: w.pen}, ...dots.map(seg => ({seg, pen: dotPen}))];
  const marks: Seg[] = [{start: a, end: b, w: dashed ? DASH_INK_PX : inkPx(w.pen.width)}, ...dots.map(g => ({...g, w: DASH_INK_PX}))];
  const value = w.old && !w.old.isLeader ? w.old.value : pxToLength(distance(a, b), s.unit, s.scaleN, k);
  added.push({id: nid, a, b, value, tool: w.tool === 'circle' ? 'line' : w.tool, ink, label: null, box: null, marks, page: -1, pageCircle: -1, shut});
  native.push({id: nid, x0: a.x, y0: a.y, x1: b.x, y1: b.y, dashes: dashed ? segsOf(dashes) : null, arc: dots.length ? segsOf(dots) : null, shut: shut ? [shut.x, shut.y] : null, page: -1, w: dashed || dots.length ? 0 : ownW(s, w.pen)});
}

/**
 * Select's Delete: the session's lines, circles and doors in the selection go, with the session's
 * area labels of shapes they made, as one Undo step. Lines already in the note stay (a plugin's
 * deletes are dropped after a sticker: sticker.ts), and stay selected, with a hint.
 */
async function deleteSelected(s: DraftSession) {
  const mine: DraftLine[] = [];
  const rest: string[] = [];
  for (const key of s.sel) {
    const L = key[0] === 'k' ? s.drawn.find(x => x.id === Number(key.slice(1))) : undefined;
    if (L && L.page < 0 && L.pageCircle < 0 && !L.isLeader) {
      mine.push(L);
    } else {
      rest.push(key);
    }
  }
  const restInk = selInk(s, rest);
  const hint = (text: string) => {
    const p = selPoint(restInk);
    if (DraftNative) {
      DraftNative.hint(text, p.x, p.y);
    }
  };
  if (!mine.length) {
    hint("Lines already in the note can't be deleted here: use the eraser");
    return;
  }
  const keys = mine.map(L => `k${L.id}`);
  const areas = selAreas(s, selInk(s, keys)).filter(A => !(A.area && A.area.page));
  const id = s.nextId++;
  const done = DraftNative ? await DraftNative.edit({id, remove: mine.map(L => L.id), add: [], cutPages: [], cutCircles: []}).catch(() => false) : false;
  if (!done || draft !== s) {
    log('draft.select.refused', {id, delete: keys});
    return;
  }
  [...mine, ...areas].forEach(L => forget(s, L));
  const step: DraftStep = {id, added: [], removed: [...mine, ...areas], cutPages: [], cutCircles: []};
  s.steps.push(step);
  const settled = settleLabels(s, [], []);
  addSettled(step, settled);
  s.sel = rest;
  s.version++;
  showSession(s);
  buildSticker(s);
  showSelection(s);
  if (rest.length) {
    hint("Lines already in the note can't be deleted here: use the eraser");
  }
  log('draft.select.delete', {id, deleted: keys, areas: areas.map(L => L.label), kept: rest, settled: settledLog(settled)});
}

/**
 * Select's taps, boxes and drags (index.js listens for DraftView's "ToScaleDraftSelect"). A tap
 * takes the line or circle there, or lets it go; on empty paper it lets everything go. A box takes
 * everything wholly inside it. With a command armed in the bar, a drag carries it out: from
 * (x0, y0) to (x1, y1), snapped as Line snaps.
 */
export async function onDraftSelect(e: any) {
  const s = draft;
  const bar = store.get().draft;
  if (!s || !e || !bar || !bar.view || bar.card || bar.finalizing || editing) {
    return;
  }
  const kind = String(e.kind);
  const hint = (text: string, p: Point) => DraftNative && DraftNative.hint(text, p.x, p.y);
  if (kind === 'tap') {
    const p = {x: Number(e.x), y: Number(e.y)};
    const key = pickAt(selectables(s), p);
    if (key) {
      s.sel = toggle(s.sel, key);
    } else if (s.sel.length) {
      s.sel = [];
    } else {
      hint('Tap lines or circles, or drag a box round them', p);
    }
    showSelection(s);
    log('draft.select.tap', {p, key, sel: s.sel});
    return;
  }
  if (kind === 'box') {
    const r = boxOf(Number(e.left), Number(e.top), Number(e.right), Number(e.bottom));
    const keys = pickInside(selectables(s), r);
    if (!keys.length) {
      hint('Nothing lies wholly inside that box', {x: r.right, y: r.bottom});
    }
    s.sel = union(s.sel, keys);
    showSelection(s);
    log('draft.select.box', {r, keys, sel: s.sel});
    return;
  }
  if (kind === 'array') {
    openArrayCard(s, e);
    return;
  }
  if (kind === 'rotate') {
    openRotateCard(s, {x: Number(e.x0), y: Number(e.y0)});
    return;
  }
  if ((kind !== 'move' && kind !== 'copy' && kind !== 'mirror') || !s.sel.length) {
    return;
  }
  const to = {x: Number(e.x1), y: Number(e.y1)};
  const d = {x: to.x - Number(e.x0), y: to.y - Number(e.y0)};
  if (!d.x && !d.y) {
    return;
  }
  editing = true;
  let why: string | null = null;
  try {
    if (kind === 'mirror') {
      const across = mirrorIn({x: Number(e.x0), y: Number(e.y0)}, to);
      why = bar.flip ? await placeSelection(s, across, "Dashed lines and doors in the note can't flip yet") : await copySelection(s, [across], 'mirror');
    } else {
      why = kind === 'move' ? await placeSelection(s, shiftBy(d), "Dashed lines and doors in the note can't move yet") : await copySelection(s, [shiftBy(d)]);
    }
  } catch (err) {
    log('draft.select.throw', errorText(err));
    why = "Couldn't change the drawing";
  } finally {
    editing = false;
  }
  if (why) {
    hint(why, to);
    log('draft.select.no', {kind, d, why});
  }
  // Copy stays armed for the next copy; Move and Mirror are done once they've happened.
  showSelection(s, kind !== 'copy' && !why ? null : undefined);
}

/** Halfway down the selection, for a keypad to keep to the other half of the page. */
function selMiddleY(s: DraftSession): number {
  const ink = selInk(s, s.sel);
  const ys = [...ink.segs.flatMap(q => [q.a.y, q.b.y]), ...ink.circles.flatMap(c => [c.c.y - c.r, c.c.y + c.r])];
  return ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
}

/** Rotate's pivot, from its tap, while its keypad is up. */
let rotatePivot: Point | null = null;

/**
 * Rotate's tap, the point to turn about (0.15.0): the keypad for the angle, over the locked view,
 * on the half of the page away from the selection. Dashed lines and doors in the note can't turn:
 * a hint instead.
 */
function openRotateCard(s: DraftSession, pivot: Point) {
  const bar = store.get().draft;
  if (!bar || !s.sel.length) {
    return;
  }
  if (s.sel.some(k => k[0] === 'f')) {
    const why = "Dashed lines and doors in the note can't turn yet";
    if (DraftNative) {
      DraftNative.hint(why, pivot.x, pivot.y);
    }
    log('draft.select.no', {kind: 'rotate', pivot, why});
    return;
  }
  rotatePivot = pivot;
  store.set({draft: {...bar, card: 'rotate', rotate: {top: selMiddleY(s) > BAR_TOP / 2}}});
  log('draft.select.pivot', {pivot, sel: s.sel});
}

/**
 * Rotate's Set: the selection turned the angle typed, anticlockwise or (`clockwise`) not, about the
 * point tapped, as one Undo step (placeSelection). Returns why it can't, or null once it has turned
 * and the card is closed. Rotate is then no longer armed; the selection stays on what turned.
 */
export async function setRotateAngle(entry: Entry, clockwise: boolean): Promise<string | null> {
  const s = draft;
  const pivot = rotatePivot;
  const bar = store.get().draft;
  if (!s || !pivot || !bar || !bar.rotate) {
    return 'Draft is closed';
  }
  if (editing) {
    return null;
  }
  if (!entry.rest) {
    return 'Type an angle';
  }
  const v = Number(entry.rest);
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(entry.rest) || !(v > 0)) {
    return 'Type an angle above 0';
  }
  if (v >= 360) {
    return 'Less than a whole turn';
  }
  const deg = clockwise ? -v : v;
  editing = true;
  let why: string | null = null;
  try {
    why = await placeSelection(s, turnAbout(pivot, deg), "Dashed lines and doors in the note can't turn yet");
  } catch (err) {
    log('draft.select.throw', errorText(err));
    why = "Couldn't change the drawing";
  } finally {
    editing = false;
  }
  if (why) {
    return why;
  }
  log('draft.select.turn', {pivot, deg, sel: s.sel});
  closeDraftCard();
  showSelection(s, null);
  return null;
}

/** Mirror's toggle in the bar: a mirrored copy, or the selection flipped in place. */
export function toggleMirrorFlip() {
  const bar = store.get().draft;
  if (!bar || bar.finalizing || bar.card) {
    return;
  }
  store.set({draft: {...bar, flip: !bar.flip}});
  log('draft.select.flip', {flip: !bar.flip});
}

/** Array's spacing, from its drag, while its keypad is up. */
let arraySpacing: Point | null = null;
/** Array makes at most this many copies at a time. */
const ARRAY_MAX = 50;

/**
 * Array's drag, the spacing (0.14.1): the keypad for how many copies, over the locked view, on the
 * half of the page away from the selection. A hint if even one copy won't fit.
 */
function openArrayCard(s: DraftSession, e: any) {
  const bar = store.get().draft;
  const olds = selWas(s);
  const to = {x: Number(e.x1), y: Number(e.y1)};
  const d = {x: to.x - Number(e.x0), y: to.y - Number(e.y0)};
  if (!bar || !olds || !s.sel.length || (!d.x && !d.y)) {
    return;
  }
  if (!copyFits(olds, shiftBy(d))) {
    if (DraftNative) {
      DraftNative.hint("That won't fit on the page", to.x, to.y);
    }
    log('draft.select.no', {kind: 'array', d, why: 'fit'});
    return;
  }
  arraySpacing = d;
  const length = labelText(Number(e.value) || pxToLength(Math.hypot(d.x, d.y), s.unit, s.scaleN, pxPerMm(s.width)), s.unit === 'mm' ? 'mm' : 'ftin');
  const deg = Math.round((Math.atan2(-d.y, d.x) * 180) / Math.PI + 360) % 360;
  const angle = deg % 45 ? deg : null;
  store.set({draft: {...bar, card: 'array', array: {spacing: length, angle, top: selMiddleY(s) > BAR_TOP / 2}}});
  log('draft.select.spacing', {d, spacing: length, angle, sel: s.sel});
}

/**
 * Array's Set: that many copies of the selection, each the spacing on from the last, as one Undo
 * step (copySelection). Returns why it can't, or null once the view has them and the card is closed.
 * Array is then no longer armed; the selection stays on the originals.
 */
export async function setArrayCount(entry: Entry): Promise<string | null> {
  const s = draft;
  const d = arraySpacing;
  const bar = store.get().draft;
  if (!s || !d || !bar || !bar.array) {
    return 'Draft is closed';
  }
  if (editing) {
    return null;
  }
  if (!entry.rest) {
    return 'Type how many copies';
  }
  if (!/^\d+$/.test(entry.rest)) {
    return 'Type a whole number';
  }
  const n = parseInt(entry.rest, 10);
  if (n < 1) {
    return 'At least 1';
  }
  if (n > ARRAY_MAX) {
    return `At most ${ARRAY_MAX} at a time`;
  }
  const olds = selWas(s);
  if (!olds) {
    return "Couldn't change the drawing";
  }
  const places = Array.from({length: n}, (_, i) => shiftBy({x: d.x * (i + 1), y: d.y * (i + 1)}));
  const over = places.findIndex(q => !copyFits(olds, q));
  if (over >= 0) {
    return over ? `Only ${over} fit on the page` : "That won't fit on the page";
  }
  editing = true;
  let why: string | null = null;
  try {
    why = await copySelection(s, places, 'array');
  } catch (err) {
    log('draft.select.throw', errorText(err));
    why = "Couldn't change the drawing";
  } finally {
    editing = false;
  }
  if (why) {
    return why;
  }
  closeDraftCard();
  showSelection(s, null);
  return null;
}

/** The bar's Move, Copy or Array: armed for the next drag, or, if it was, not. */
export function setSelectCommand(command: SelectCommand) {
  const s = draft;
  const bar = store.get().draft;
  if (!s || !bar || bar.finalizing || bar.card || !s.sel.length) {
    return;
  }
  const now = bar.sel.command === command ? null : command;
  showSelection(s, now);
  log('draft.select.command', {command: now, sel: s.sel});
}

/** The bar's Delete. */
export async function deleteSelection() {
  const s = draft;
  const bar = store.get().draft;
  if (!s || !bar || bar.finalizing || bar.card || editing || !s.sel.length) {
    return;
  }
  editing = true;
  try {
    await deleteSelected(s);
  } catch (err) {
    log('draft.select.throw', errorText(err));
  } finally {
    editing = false;
  }
}

// ---------- Extend and Corner (0.16.0) ----------

/** Extend takes the line within this many px of the tap. */
const EXTEND_HIT_PX = 24;
/** Corner takes two lines within CORNER_REACH_PX of the tap that meet (or would) within CORNER_HIT_PX of it. */
const CORNER_HIT_PX = 40;
const CORNER_REACH_PX = 100;

/** No circle's leader follows an Extend's or a Corner's lines. */
const noLeads = () => ({shift: new Map<string, Point>(), keys: new Set<string>()});

const sameP = (p: Point, q: Point) => p.x === q.x && p.y === q.y;

/**
 * A tap with Trim's Extend (index.js listens for DraftView's "ToScaleDraftExtend"): the end of the
 * line nearest the tap goes on to the first line or circle ahead of it (modify.ts extendEnd), and
 * its label reads its new length, as one Undo step; a line in the note changes at Done, as Dim's
 * do. Else a hint by the pen.
 */
export async function onDraftExtend(e: any) {
  const s = draft;
  const bar = store.get().draft;
  if (!s || !e || !bar || !bar.view || bar.card || bar.finalizing || editing) {
    return;
  }
  const p = {x: Number(e.x), y: Number(e.y)};
  const hint = (text: string, why: string) => {
    if (DraftNative) {
      DraftNative.hint(text, p.x, p.y);
    }
    log('draft.extend.miss', {p, why});
  };
  const world = dimWorld(s);
  const hit = endNear(world.lines, p, EXTEND_HIT_PX);
  if (!hit) {
    return hint("Tap near a line's end to extend it", 'no line');
  }
  const L = hit.line;
  if (L.door || L.fixed) {
    return hint(L.door ? "Doors can't be extended" : "Dashed lines and doors in the note can't be extended yet", L.key);
  }
  const walls = {lines: world.lines.filter(M => M.key !== L.key), circles: world.circles};
  const to = extendEnd(L.a, L.b, hit.b, walls);
  if (!to) {
    return hint('Nothing ahead to extend it to', L.key);
  }
  const edit: DimEdit = {kind: 'line', lines: [{key: L.key, a: hit.b ? L.a : to, b: hit.b ? to : L.b, how: 'stretched'}], circles: []};
  if (!editFits(edit, TOOLBAR_LEFT, BAR_TOP)) {
    return hint("That won't fit on the page", L.key);
  }
  editing = true;
  try {
    await applyDim(s, edit, noLeads(), null, {as: 'extend'});
  } catch (err) {
    log('draft.extend.throw', errorText(err));
  } finally {
    editing = false;
  }
}

/** The bar's Trim | Extend, while Trim is the tool: what a tap does, for this session. */
export function setTrimExtend(extend: boolean) {
  const bar = store.get().draft;
  if (!bar || bar.finalizing || bar.card || bar.extend === extend) {
    return;
  }
  store.set({draft: {...bar, extend}});
  log('draft.trim.mode', {extend});
}

/** The corner Corner's keypad is open for. */
let cornerPick: Corner | null = null;
/** The size last set for a corner, and its keypad's units: Set with nothing typed uses it again. */
let cornerLast: {entry: Entry; unit: Unit} | null = null;

/**
 * A tap with Corner (index.js listens for DraftView's "ToScaleDraftCorner"): the two lines that meet
 * there, or would if extended (modify.ts cornerAt), framed, and the keypad for the radius (Round)
 * or how far back (Chamfer), on the half of the page away from the corner; else a hint by the pen.
 */
export function onDraftCorner(e: any) {
  const s = draft;
  const bar = store.get().draft;
  if (!s || !e || !bar || !bar.view || bar.card || bar.finalizing || editing) {
    return;
  }
  const p = {x: Number(e.x), y: Number(e.y)};
  // Not an arc's chords or a chamfer this session made: tapped again, a corner finds its two lines.
  const own = new Set(s.drawn.filter(L => L.tool === 'corner').map(L => `k${L.id}`));
  const lines = dimWorld(s).lines.filter(L => !L.door && !L.fixed && !own.has(L.key));
  const k = cornerAt(lines, p, CORNER_HIT_PX, CORNER_REACH_PX);
  if (!k) {
    if (DraftNative) {
      DraftNative.hint('Tap where two lines meet', p.x, p.y);
    }
    log('draft.corner.miss', {p});
    return;
  }
  cornerPick = k;
  const last = cornerLast && cornerLast.unit === s.unit ? entryText(cornerLast.entry, s.unit) : null;
  const frame: Selection = {count: 0, segs: [k.first.line, k.second.line].flatMap(L => [L.a.x, L.a.y, L.b.x, L.b.y]), circles: [], command: null};
  store.set({draft: {...bar, card: 'corner', corner: {chamfer: bar.chamfer, unit: s.unit, last, top: k.at.y > BAR_TOP / 2}, sel: frame}});
  log('draft.corner.open', {p, at: k.at, lines: [k.first.line.key, k.second.line.key], keep: [k.first.far, k.second.far]});
}

/**
 * Corner's keypad's Set: the corner made (modify.ts makeCorner), sharp for 0, as one Undo step: its
 * lines cut or extended to it, their labels reading their new lengths, and Round's arc or Chamfer's
 * line in their pen (the note's if theirs differ), unlabelled. Nothing typed: the size last set.
 * Returns why it can't, or null once the view has it and the card is closed.
 */
export async function setCornerSize(entry: Entry): Promise<string | null> {
  const s = draft;
  const k = cornerPick;
  const bar = store.get().draft;
  if (!s || !k || !bar || !bar.corner) {
    return 'Draft is closed';
  }
  if (editing) {
    return null;
  }
  const {unit, chamfer} = bar.corner;
  const typed = entry.ft !== null || entry.rest !== '' ? entry : cornerLast && cornerLast.unit === unit ? cornerLast.entry : entry;
  const v = entryValue(typed, unit);
  if (!v.ok && v.reason !== 'zero') {
    return v.reason === 'empty' ? (chamfer ? 'Type how far back, or 0' : 'Type a radius, or 0') : 'Not a length';
  }
  const size = v.ok ? lengthToPx(v.value, unit, s.scaleN, pxPerMm(s.width)) : 0;
  const was = [k.first, k.second].map(sd => dimWas(s, sd.line.key));
  if (was.some(w => !w)) {
    return "Couldn't change the drawing";
  }
  const [w1, w2] = was as DimWas[];
  if (size > 0 && (w1.tool === 'dashed' || w2.tool === 'dashed')) {
    return 'Dashed lines take a sharp corner only';
  }
  // A corner made here before (its arc or chamfer joins the two lines' ends) goes: this one replaces it.
  const ends = [k.first, k.second].map(sd => (sd.keepsA ? sd.line.b : sd.line.a));
  const drop = cornerBetween(s, ends[0], ends[1]);
  const made = makeCorner(k, {chamfer, size});
  if (made === 'meets') {
    return 'They meet there already';
  }
  if (made === 'big') {
    return chamfer ? 'Too far back for these lines' : 'Too big a radius for these lines';
  }
  const same = (q: {a: Point; b: Point}, L: DraftLine) => (sameP(q.a, L.a) && sameP(q.b, L.b)) || (sameP(q.a, L.b) && sameP(q.b, L.a));
  if (!made.lines.length && made.added.length === drop.length && made.added.every(q => drop.some(L => same(q, L)))) {
    return 'That corner is made already';
  }
  const edit: DimEdit = {kind: 'line', lines: made.lines.map(c => ({...c, how: 'stretched'})), circles: []};
  const all: DimEdit = {...edit, lines: [...edit.lines, ...made.added.map((q, i) => ({key: `x${i}`, a: q.a, b: q.b, how: 'moved' as const}))]};
  if (!editFits(all, TOOLBAR_LEFT, BAR_TOP)) {
    return "That won't fit on the page";
  }
  const samePen = w1.pen.type === w2.pen.type && w1.pen.width === w2.pen.width && w1.pen.color === w2.pen.color;
  const pen = samePen ? w1.pen : s.pen;
  editing = true;
  let done = false;
  try {
    done = !!(await applyDim(s, edit, noLeads(), null, {as: 'corner', extra: made.added.map(q => ({...q, pen})), drop}));
  } catch (err) {
    log('draft.corner.throw', errorText(err));
  } finally {
    editing = false;
  }
  if (!done) {
    return "Couldn't change the drawing";
  }
  cornerLast = {entry: typed, unit};
  closeDraftCard();
  return null;
}

/**
 * The arc or chamfer a corner made this session between the ends `p` and `q`: Corner's lines, end to
 * end (within a pixel) from one to the other; none if they don't join them.
 */
function cornerBetween(s: DraftSession, p: Point, q: Point): DraftLine[] {
  const pool = s.drawn.filter(L => L.tool === 'corner');
  const chain: DraftLine[] = [];
  let at = p;
  while (chain.length <= pool.length) {
    if (chain.length && distance(at, q) <= 1) {
      return chain;
    }
    const next = pool.find(L => !chain.includes(L) && (distance(L.a, at) <= 1 || distance(L.b, at) <= 1));
    if (!next) {
      return [];
    }
    chain.push(next);
    at = distance(next.a, at) <= 1 ? next.b : next.a;
  }
  return [];
}

/** The bar's Round | Chamfer, while Corner is the tool: what its keypad's size makes, for this session. */
export function setCornerChamfer(chamfer: boolean) {
  const bar = store.get().draft;
  if (!bar || bar.finalizing || bar.card || bar.chamfer === chamfer) {
    return;
  }
  store.set({draft: {...bar, chamfer}});
  log('draft.corner.mode', {chamfer});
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
  if (draft && tool !== 'select' && draft.sel.length) {
    // Another tool lets the selection go.
    draft.sel = [];
    showSelection(draft, null);
  }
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
