/**
 * ToScale's flows. Since 0.12.0 ToScale is Draft mode (Matt, 2026-12-06): its one button opens Draft,
 * which draws lines and shapes live and writes them into the note at Done. Draft's settings card
 * (its toolbar's gear, and by itself on a page with no scale note) holds the page's scale, the units
 * and Convert labels. Outside Draft nothing of ToScale's runs: no pen listener, no lasso buttons.
 */
import {NativeModules} from 'react-native';
import {PluginCommAPI, PluginFileAPI, PluginManager} from 'sn-plugin-lib';
import {DASH_INK_PX, DraftTool, Pen, dashPen, dashSegs, doors, draftStep, dropDots, joinDashes, leafPen, notePen, segsOf, toolNamed} from './draft';
import {PageText, Seg, clearOf, findSeg, inkPx, spotFor} from './drawing';
import {Point, Unit, distance, pxPerMm} from './geometry';
import {PageLine, findLine, selectLine, setLinePoints} from './lineOps';
import {errorText, log} from './log';
import {PageCircle, PageDrawing, convertLabels, insertLabel, readDrawing, rewriteLabel} from './labelOps';
import {LabelBox, LabelKind, convertLabel, labelText, placeLabelClear} from './labels';
import type {Rect} from './pageLayout';
import {insertScaleNote, pageIsEmpty, readPageScale, rewriteScaleNote} from './pageScale';
import {NO_PERMISSION, permissionGate} from './permissions';
import {nextSides} from './settings';
import {getSettings, loadSettings, updateSettings} from './settingsStore';
import {CONVERTING, DraftLabel, DraftState, ScaleLock, store} from './store';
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
  if (!bar || !bar.card || converting) {
    return;
  }
  store.set({draft: {...bar, card: null}});
  log('draft.card', {card: null, scaleN: draft && draft.scaleN, unit: draft && draft.unit});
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
    const r = await convertLabels(s.path, s.page, s.width, to);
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
  const cut = new Set(cutPages(s).map(n => s.segs[n] && (s.segs[n] as PageSeg).label));
  const page = d.texts.filter(t => !cut.has(t)).map(t => t.rect);
  const mine = s.drawn.flatMap(L => (L.box ? [L.box.rect] : []));
  s.taken = [...page, ...mine];
}

/**
 * The session's labels in `to`, each changed one placed again for its new text. A circle's keeps
 * its "Ø". Returns how many changed.
 */
function convertSessionLabels(s: DraftSession, to: LabelKind): number {
  const changes: [DraftLine, string][] = [];
  for (const L of s.drawn) {
    if (L.label && L.box) {
      const circle = L.label.startsWith('Ø');
      const text = convertLabel(circle ? L.label.slice(1) : L.label, to);
      const next = text === null ? L.label : circle ? `Ø${text}` : text;
      if (next !== L.label) {
        changes.push([L, next]);
      }
    }
  }
  changes.forEach(([L]) => untake(s, (L.box as LabelBox).rect));
  changes.forEach(([L, text]) => labelLine(s, L, text));
  return changes.length;
}

// ---------- Draft mode (0.9.0) ----------

/** Draft's bars before anything is drawn. */
const freshBar = (tool: DraftTool): DraftState => ({
  view: null,
  lines: 0,
  circles: 0,
  trims: 0,
  failed: 0,
  labels: [],
  masks: [],
  tool,
  finalizing: false,
  card: null,
  noted: false,
  scaleLock: null,
  convert: null,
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
      steps: [],
      failed: 0,
      version: 0,
      built: null,
      building: null,
    };
    draft = session;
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
 * Gives a line its label, `text` or its length in the session's units: beside its middle, clear of
 * the page's ink and labels and of what Draft has added. A circle's ("Ø3ft") goes by the line across
 * its top.
 */
function labelLine(s: DraftSession, L: DraftLine, text?: string) {
  const c = L.ink.length === 1 ? L.ink[0].circle : undefined;
  if (text === undefined) {
    const t = labelText(L.value, s.unit === 'mm' ? 'mm' : 'ftin');
    text = c ? `Ø${t}` : t;
  }
  L.label = text;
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

/** The bar's counts, the labels Draft's view draws, and whether the card may change the scale. */
function showSession(s: DraftSession) {
  const bar = store.get().draft;
  if (bar && store.get().mode === 'draft' && draft === s) {
    const labels: DraftLabel[] = s.drawn.flatMap(L => (L.label && L.box ? [{id: L.id, text: L.label, ...L.box.rect, align: L.box.align}] : []));
    // The old labels of page lines Trim cut, painted over until Done rewrites them.
    const masks: DraftLabel[] = cutPages(s).flatMap(n => {
      const t = s.segs[n] && (s.segs[n] as PageSeg).label;
      return t ? [{id: -1, text: t.text, ...t.rect, align: t.align}] : [];
    });
    const trims = s.steps.filter(x => x.removed.length || x.cutPage >= 0).length;
    const circles = s.drawn.filter(L => L.ink.length === 1 && L.ink[0].circle).length;
    store.set({draft: {...bar, lines: s.drawn.filter(L => L.page < 0).length - circles, circles, trims, failed: s.failed, labels, masks, scaleLock: scaleLock(s)}});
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
 * it: each moved to its longest piece (moveLine). Then the page's scale note, if it has none or the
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
