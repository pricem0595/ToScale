/**
 * Reading and changing a straight line (and, for Dim, a circle) on the open page. Every call here
 * was measured on the Nomad first; the comments say what each choice avoids.
 */
import {PluginCommAPI, PluginFileAPI} from 'sn-plugin-lib';
import type {Point} from './geometry';
import {errorText, log} from './log';

export type PageLine = {
  num: number;
  start: Point;
  end: Point;
  path: string;
  page: number;
  pageWidth: number;
  pageHeight: number;
};

const ok = (r: any) => (r && r.success ? r.result : undefined);

export function isStraightLine(el: any): boolean {
  return !!el && el.type === 700 && !!el.geometry && el.geometry.type === 'straightLine';
}

function recycle(el: any) {
  if (el && el.uuid) {
    PluginCommAPI.recycleElement(el.uuid);
  }
}

async function readElement(path: string, page: number, num: number): Promise<any> {
  // getElement reads one element. If it fails, fall back to the full page read the probe used.
  try {
    const one = ok(await PluginFileAPI.getElement(path, page, num));
    if (one) {
      return one;
    }
  } catch (e) {
    log('getElement.throw', errorText(e));
  }
  const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
  const found = all.find(e => e.numInPage === num) || null;
  all.forEach(e => e !== found && recycle(e));
  return found;
}

/**
 * The final line after the pen lift, by its numInPage from the pen-up event. Not getLastElement
 * (it lags and returns a hidden record) and not uuid (it changes on every read). The page can
 * need a second read before the line appears, so this retries with native calls only: JS timers
 * stall while the plugin view is closed.
 */
export async function readLine(num: number, attempts = 8): Promise<PageLine | null> {
  const path = ok(await PluginCommAPI.getCurrentFilePath());
  const page = ok(await PluginCommAPI.getCurrentPageNum());
  if (typeof path !== 'string' || typeof page !== 'number') {
    log('readLine.noPage', {path, page});
    return null;
  }
  for (let i = 1; i <= attempts; i++) {
    const el = await readElement(path, page, num);
    if (!el) {
      continue;
    }
    if (!isStraightLine(el)) {
      log('readLine.notLine', {num, type: el.type});
      recycle(el);
      return null;
    }
    const [a, b] = el.geometry.points;
    recycle(el);
    const size = ok(await PluginFileAPI.getPageSize(path, page)) || {};
    const line: PageLine = {
      num,
      start: {x: a.x, y: a.y},
      end: {x: b.x, y: b.y},
      path,
      page,
      pageWidth: size.width || 1404,
      pageHeight: size.height || 1872,
    };
    log('readLine', {num, tries: i, start: line.start, end: line.end, w: line.pageWidth, h: line.pageHeight});
    return line;
  }
  log('readLine.missing', {num, attempts});
  return null;
}

/**
 * The straight line on the open page from `a` to `b` (either way round, each end within 2 px), as a
 * PageLine for selectLine, or null. By its ends, not a number read earlier: numbers can change as
 * the page is written.
 */
export async function findLine(path: string, page: number, a: Point, b: Point): Promise<PageLine | null> {
  const near = (p: any, q: Point) => !!p && Math.abs(p.x - q.x) <= 2 && Math.abs(p.y - q.y) <= 2;
  const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
  const el = all.find(e => {
    if (!isStraightLine(e)) {
      return false;
    }
    const [p0, p1] = e.geometry.points;
    return (near(p0, a) && near(p1, b)) || (near(p0, b) && near(p1, a));
  });
  const line: PageLine | null = el
    ? {num: el.numInPage, start: {x: el.geometry.points[0].x, y: el.geometry.points[0].y}, end: {x: el.geometry.points[1].x, y: el.geometry.points[1].y}, path, page, pageWidth: 1404, pageHeight: 1872}
    : null;
  all.forEach(recycle);
  return line;
}

/** Box centres along the line, middle first, then away from the ends where other lines meet. */
const LASSO_TS = [0.5, 0.35, 0.65, 0.2, 0.8];
const LASSO_HALF = 8;

/**
 * Lasso exactly this line and return the editor's copy of its geometry, or null. lassoElements
 * catches anything that reaches into the box, and the Nomad snaps corners onto line ends, so a
 * whole-line box catches neighbours. Small boxes along the line avoid them (P3, build 5).
 */
export async function selectLine(line: PageLine): Promise<any | null> {
  const tries: any[] = [];
  for (const t of LASSO_TS) {
    const cx = line.start.x + (line.end.x - line.start.x) * t;
    const cy = line.start.y + (line.end.y - line.start.y) * t;
    const rect = {
      left: Math.floor(cx - LASSO_HALF),
      top: Math.floor(cy - LASSO_HALF),
      right: Math.ceil(cx + LASSO_HALF),
      bottom: Math.ceil(cy + LASSO_HALF),
    };
    await PluginCommAPI.lassoElements(rect);
    const els: any[] = ok(await PluginCommAPI.getLassoElements()) || [];
    const caught = els.map(e => e.numInPage);
    els.forEach(recycle);
    tries.push({t, caught});
    if (caught.length === 1 && caught[0] === line.num) {
      const geos: any[] = ok(await PluginCommAPI.getLassoGeometries()) || [];
      const g = geos.find(x => x && x.type === 'straightLine');
      if (g) {
        log('selectLine', {num: line.num, tries});
        return g;
      }
    }
    if (caught.length > 0) {
      await PluginCommAPI.setLassoBoxState(2);
    }
  }
  log('selectLine.failed', {num: line.num, tries});
  return null;
}

/**
 * Read the page until it shows a straight line from `start` to `end` (within 2 px), so an edit has
 * landed, then `extra` more reads to give the note app time to finish. No JS timers: they stall
 * while the plugin view is closed. Returns the read that found the line, or 0.
 */
export async function awaitLine(path: string, page: number, start: Point, end: Point, extra = 0, maxReads = 10): Promise<number> {
  const near = (p: any, q: Point) => !!p && Math.abs(p.x - q.x) <= 2 && Math.abs(p.y - q.y) <= 2;
  let found = 0;
  for (let i = 1; i <= maxReads && !found; i++) {
    const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
    if (all.some(el => isStraightLine(el) && near(el.geometry.points[0], start) && near(el.geometry.points[1], end))) {
      found = i;
    }
    all.forEach(recycle);
  }
  for (let i = 0; i < extra; i++) {
    const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
    all.forEach(recycle);
  }
  return found;
}

/**
 * Set the selected line's two points (either end can move: Set length keeps the end on a fixed
 * line). modifyLassoGeometry goes through the editor, so one Nomad Undo restores the original and
 * earlier history survives. The page-data writes (modifyPageElements, deletePageElements) resize
 * too but break Undo, so they are never used.
 */
export async function setLinePoints(geometry: any, start: Point, end: Point): Promise<boolean> {
  const res: any = await PluginCommAPI.modifyLassoGeometry({...geometry, points: [start, end]});
  const done = !!(res && res.success && res.result);
  log('setLinePoints', {start, end, done, error: res && res.error});
  if (!done) {
    // The modify closes the lasso when it succeeds; on failure, don't leave a lasso box behind.
    await PluginCommAPI.setLassoBoxState(2);
  }
  return done;
}

/** Where round a circle's edge selectCircle tries its lasso box: right, bottom, left, top, then between. */
const CIRCLE_TURNS = [0, 0.5, 1, 1.5, 0.25, 0.75, 1.25, 1.75].map(t => t * Math.PI);

/**
 * Lasso exactly the circle round `c`, `r` px to its edge, and return the editor's copy of its
 * geometry, or null: a small box on its edge, as selectLine's on a line, tried round the circle
 * until the lasso holds only it.
 */
export async function selectCircle(c: Point, r: number): Promise<any | null> {
  const tries: any[] = [];
  for (const t of CIRCLE_TURNS) {
    const x = c.x + r * Math.cos(t);
    const y = c.y + r * Math.sin(t);
    const rect = {left: Math.floor(x - LASSO_HALF), top: Math.floor(y - LASSO_HALF), right: Math.ceil(x + LASSO_HALF), bottom: Math.ceil(y + LASSO_HALF)};
    await PluginCommAPI.lassoElements(rect);
    const els: any[] = ok(await PluginCommAPI.getLassoElements()) || [];
    const caught = els.length;
    els.forEach(recycle);
    tries.push({t: Math.round((t * 180) / Math.PI), caught});
    if (caught === 1) {
      const geos: any[] = ok(await PluginCommAPI.getLassoGeometries()) || [];
      const g = geos.find(q => q && q.type === 'GEO_circle');
      const gc = g && g.ellipseCenterPoint;
      if (gc && Math.abs(gc.x - c.x) <= 3 && Math.abs(gc.y - c.y) <= 3) {
        log('selectCircle', {c, r, tries, major: g.ellipseMajorAxisRadius, minor: g.ellipseMinorAxisRadius});
        return g;
      }
      tries[tries.length - 1].geos = geos.map(q => q && q.type);
    }
    if (caught > 0) {
      await PluginCommAPI.setLassoBoxState(2);
    }
  }
  log('selectCircle.failed', {c, r, tries});
  return null;
}

/**
 * Move and resize the selected circle `g` (from selectCircle, whose radius on the page was `r`) to
 * centre `c` and radius `rNew`: modifyLassoGeometry, an editor edit like setLinePoints', so one note
 * Undo puts it back. Its axes are scaled as read, whatever unit the note keeps them in.
 */
export async function setCircle(g: any, r: number, c: Point, rNew: number): Promise<boolean> {
  const f = rNew / r;
  const major = Number(g.ellipseMajorAxisRadius) || 0;
  const minor = Number(g.ellipseMinorAxisRadius) || major;
  const res: any = await PluginCommAPI.modifyLassoGeometry({...g, ellipseCenterPoint: {x: c.x, y: c.y}, ellipseMajorAxisRadius: major * f, ellipseMinorAxisRadius: minor * f});
  const done = !!(res && res.success && res.result);
  log('setCircle', {c, rNew, major: major * f, done, error: res && res.error});
  if (!done) {
    await PluginCommAPI.setLassoBoxState(2);
  }
  return done;
}

/** The page's circles as stored, centre and both axes as read, within `px` of centre `c`: to check an edit landed. */
export async function circlesNear(path: string, page: number, c: Point, px = 3): Promise<{c: Point; major: number; minor: number}[]> {
  const all: any[] = ok(await PluginFileAPI.getElements(page, path)) || [];
  const out: {c: Point; major: number; minor: number}[] = [];
  for (const el of all) {
    const g = el && el.type === 700 ? el.geometry : null;
    const gc = g && g.ellipseCenterPoint;
    if (gc && Math.abs(gc.x - c.x) <= px && Math.abs(gc.y - c.y) <= px) {
      out.push({c: {x: gc.x, y: gc.y}, major: Number(g.ellipseMajorAxisRadius), minor: Number(g.ellipseMinorAxisRadius)});
    }
  }
  all.forEach(recycle);
  return out;
}
