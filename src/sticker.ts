/**
 * A Draft session's lines as one sticker (0.11.0): Done writes every line of the session this way
 * (solid lines, dashed lines' dashes, doors' leaves and arc dots, each in its own pen), one Undo step
 * and two page redraws (insert, move) for the lot, where a write per element is an Undo step and a
 * page redraw each (about 130 ms plus 15 ms per text box on the page). Measured on the Nomad,
 * 2026-12-04:
 * - makeSticker: createElement(700) per element with its geometry, then convertElement2Sticker,
 *   which the note app does at about 70 ms an element (0.6 s for 6, 3.5 s for 50). Plain objects in
 *   place of createElement's are refused ("Invalid API parameters"). The SDK's own call holds React
 *   Native's native-modules thread all that time, so nothing else from JS reaches native code
 *   meanwhile (a label waited 3 s); StickerModule.kt runs it on a thread of its own. Only lines go
 *   in a sticker: the note app builds it from trails (generateStickerByTrails), not text boxes.
 * - placeSticker: insertSticker lands it at the page centre as a lasso selection, a moment (about
 *   0.3 s) after it returns. getLassoGeometries and getLassoRect then give points in one frame, not
 *   the page's, so it moves by the difference between where the lines are and where they should be
 *   (resizeLassoRect at the same size), and lands to the pixel. The insert and the move are one Undo
 *   step. setLassoBoxState(2) drops the lasso.
 * - The lasso shows while it lands: its box and its toolbar, at the page centre and then round the
 *   lines, until the note has redrawn the page after the drop (about 1 s on a page with many
 *   labels). setLassoBoxState(1) on sight hides only the box's handles.
 * - After a sticker the note app ignores every plugin deleteLassoElements (it reports success) until
 *   the user next lassoes with the pen: its lassoTrailStatus stays 2 (2026-12-05, from its code). So
 *   Draft deletes nothing: a session stays in Draft's own view until Done.
 */
import {NativeModules} from 'react-native';
import {PluginCommAPI, PluginManager} from 'sn-plugin-lib';
import {Pen, circleGeometry, draftGeometry} from './draft';
import type {Seg} from './drawing';
import type {Point} from './geometry';

const ok = (r: any) => (r && r.success ? r.result : undefined);

/**
 * One element of a sticker, in its pen: a straight line, or a circle (centre and radius; `seg` is
 * then its centre, both ends).
 */
export type Ink = {seg: Seg; pen: Pen; circle?: {c: Point; r: number}};

/** The geometry insertGeometry, or a sticker, gets for `ink`. */
export function inkGeometry(ink: Ink) {
  return ink.circle ? circleGeometry(ink.circle.c, ink.circle.r, ink.pen) : draftGeometry(ink.seg.start, ink.seg.end, ink.pen);
}

/**
 * The points placeSticker lines a sticker up by: lines' ends, and circles' centres. The lasso's
 * geometries give the same points (geoPoints), in its own frame.
 */
export function inkPoints(ink: Ink[]): Point[] {
  return ink.flatMap(i => (i.circle ? [i.circle.c] : [i.seg.start, i.seg.end]));
}

/** convertElement2Sticker off the native-modules thread (StickerModule.kt). */
const Sticker: {convert(params: object): Promise<any>} | undefined = NativeModules.ToScaleSticker;

/** Nomad, in convertElement2Sticker's machineType. */
const NOMAD = 4;
/** How long to wait for the inserted sticker's lasso, in steps of WAIT_STEP_MS. */
const LASSO_WAIT_STEPS = 40;
const WAIT_STEP_MS = 50;
/** The sticker file, in the plugin's folder: one is made and placed at a time. */
const STICKER_FILE = 'draft-lines.sticker';

function geoPoints(geos: unknown): Point[] {
  const out: Point[] = [];
  for (const g of Array.isArray(geos) ? geos : []) {
    const c = g && g.type === 'GEO_circle' ? g.ellipseCenterPoint : null;
    if (c && Number.isFinite(c.x) && Number.isFinite(c.y)) {
      out.push({x: c.x, y: c.y});
      continue;
    }
    for (const p of (g && g.points) || []) {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        out.push({x: p.x, y: p.y});
      }
    }
  }
  return out;
}

const minXY = (ps: Point[]): Point => ({x: Math.min(...ps.map(p => p.x)), y: Math.min(...ps.map(p => p.y))});

/** The sticker file for `ink`, or null if it couldn't be made; info for the log. */
export async function makeSticker(ink: Ink[], page: number): Promise<{path: string | null; info: any}> {
  const t = Date.now();
  const info: any = {elements: ink.length};
  const els: any[] = [];
  try {
    for (const item of ink) {
      const r: any = await PluginCommAPI.createElement(700);
      const el = ok(r);
      if (!el) {
        info.create = r && r.error;
        return {path: null, info};
      }
      el.type = 700;
      el.pageNum = page;
      el.thickness = item.pen.width;
      el.geometry = {...inkGeometry(item), showLassoAfterInsert: false};
      els.push(el);
    }
    info.circles = ink.filter(i => i.circle).length || undefined;
    const path = `${await PluginManager.getPluginDirPath()}/${STICKER_FILE}`;
    const params = {machineType: NOMAD, elements: els, stickerPath: path};
    let r: any = Sticker ? await Sticker.convert(params) : null;
    if (!r || (r.error && r.error.code === -1)) {
      info.ownThread = false;
      r = await PluginCommAPI.convertElement2Sticker(params);
    }
    info.makeMs = Date.now() - t;
    if (!ok(r)) {
      info.convert = r && r.error;
      return {path: null, info};
    }
    return {path, info};
  } catch (e) {
    info.throw = String(e);
    return {path: null, info};
  } finally {
    for (const el of els) {
      if (el && el.uuid) {
        PluginCommAPI.recycleElement(el.uuid);
      }
    }
  }
}

/**
 * Insert the sticker at `path` and move it onto `points`, where its lines' ends and circles' centres
 * should be (inkPoints). 'placed' when it is where it should be; 'none' when nothing was left on the
 * page (not inserted, or removed again after a failed move), so the caller can write the lines one by
 * one; 'lost' when it went in but its lasso never turned up to move it (it sits at the page centre).
 */
export async function placeSticker(path: string, points: Point[], wait: (ms: number) => Promise<void>, info: any): Promise<'placed' | 'none' | 'lost'> {
  const t = Date.now();
  const r: any = await PluginCommAPI.insertSticker(path);
  if (!ok(r)) {
    info.insert = r && r.error;
    return 'none';
  }
  let got: Point[] = [];
  for (let i = 0; i < LASSO_WAIT_STEPS && !got.length; i++) {
    got = geoPoints(ok(await PluginCommAPI.getLassoGeometries()));
    if (!got.length) {
      await wait(WAIT_STEP_MS);
    }
  }
  info.lassoMs = Date.now() - t;
  const rect: any = got.length ? ok(await PluginCommAPI.getLassoRect()) : null;
  if (!rect) {
    info.lasso = got.length ? 'no rect' : 'never';
    return 'lost';
  }
  const want = minXY(points);
  const at = minXY(got);
  const dx = Math.round(want.x - at.x);
  const dy = Math.round(want.y - at.y);
  info.move = [dx, dy];
  if (dx || dy) {
    const moved: any = await PluginCommAPI.resizeLassoRect({left: rect.left + dx, top: rect.top + dy, right: rect.right + dx, bottom: rect.bottom + dy});
    if (!ok(moved)) {
      info.resize = moved && moved.error;
      const gone: any = await PluginCommAPI.deleteLassoElements();
      info.deleted = !!ok(gone);
      return ok(gone) ? 'none' : 'lost';
    }
  }
  await PluginCommAPI.setLassoBoxState(2);
  info.placeMs = Date.now() - t;
  return 'placed';
}
