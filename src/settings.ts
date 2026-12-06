/**
 * Settings: pure functions only. Reading and writing the file is in
 * settingsStore.ts.
 *
 * Scales belong to pages (Matt, 2026-12-02) and live on the page itself, as a scale note in the
 * bottom bar (pageLayout.ts). The settings file only holds the scale last picked, for pages ToScale
 * hasn't used yet. Files from 0.3.0 also hold per-note scales ("noteScales"); those are ignored.
 */
import type {Unit} from './geometry';

export type Settings = {
  /** What the keypad types in. */
  unit: Unit;
  /**
   * Scale 1:N a page gets the first time ToScale is used on it: the one last picked in Settings >
   * Scale for this page (Matt, 2026-12-04: no separate default). The name is kept from when it was
   * its own setting, so settings files still read.
   */
  defaultScaleN: number;
  /** Draft mode writes a dimension label beside each line it draws (0.9.0). */
  draftLabels: boolean;
  /** How many sides Draft's Polygon tool draws (0.11.0): one of POLYGON_SIDES. */
  draftSides: number;
  /**
   * ToScale is on: it watches pen lifts and offers Draft and its lasso buttons. Off, it does none
   * of that, so nothing of ToScale's runs while the pen is in use; only the settings open, to turn
   * it back on (Matt, 2026-12-04, 0.10.3-0.10.4).
   */
  enabled: boolean;
};

/**
 * The preset scales, beside a Custom button that takes any other 1:N (Matt, 2026-12-03: 1:1, 1:2,
 * 1:10 and 1:20 dropped; 1:12, 1:24, 1:70, 1:96, 1:100 and Custom added). A page's scale can change
 * only while nothing is drawn on it (Matt, 2026-12-04: no rescaling).
 */
export const SCALE_PRESETS = [5, 12, 24, 30, 48, 50, 70, 96, 100];

/** The largest scale a page's note can say, preset or custom. */
export const MAX_SCALE = 999999;
const FILE_VERSION = 3;

/**
 * The side counts Draft's Polygon tool offers, in the order the bar's button steps through them.
 * Here rather than in draft.ts: settings.ts imports nothing at run time, as labels.ts reaches it
 * (through pageLayout.ts) and draft.ts reaches labels.ts (through drawing.ts).
 */
export const POLYGON_SIDES = [3, 4, 5, 6, 8];

/** The side count after `n` on the bar's button. */
export function nextSides(n: number): number {
  const i = POLYGON_SIDES.indexOf(n);
  return POLYGON_SIDES[(i + 1) % POLYGON_SIDES.length];
}

export const DEFAULT_SETTINGS: Settings = {unit: 'ftin', defaultScaleN: 50, draftLabels: false, draftSides: 6, enabled: true};

export function validScale(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= MAX_SCALE;
}

/** Read the settings file's text. Anything missing or invalid falls back to the default. */
export function parseSettings(text: string | null | undefined): Settings {
  let raw: any = null;
  try {
    raw = text ? JSON.parse(text) : null;
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {...DEFAULT_SETTINGS};
  }
  return {
    unit: raw.unit === 'mm' || raw.unit === 'ftin' ? raw.unit : DEFAULT_SETTINGS.unit,
    // Any valid scale: a preset, a custom one, or one that was a preset before (1:20).
    defaultScaleN: validScale(raw.defaultScaleN) ? raw.defaultScaleN : DEFAULT_SETTINGS.defaultScaleN,
    draftLabels: typeof raw.draftLabels === 'boolean' ? raw.draftLabels : DEFAULT_SETTINGS.draftLabels,
    draftSides: POLYGON_SIDES.includes(raw.draftSides) ? raw.draftSides : DEFAULT_SETTINGS.draftSides,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_SETTINGS.enabled,
  };
}

export function serializeSettings(s: Settings): string {
  return JSON.stringify({version: FILE_VERSION, ...s}, null, 2);
}

/** "1:48", "1:2.5". */
export function scaleText(n: number): string {
  return `1:${Number(n.toFixed(3))}`;
}

/**
 * N of a custom 1:N typed on the keypad ("36", "2.5"), or null if it isn't a scale. Rounded to the
 * three decimals scaleText shows, so the scale note reads back as the scale that was set.
 */
export function customScale(typed: string): number | null {
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(typed)) {
    return null;
  }
  const n = Number(Number(typed).toFixed(3));
  return validScale(n) ? n : null;
}
