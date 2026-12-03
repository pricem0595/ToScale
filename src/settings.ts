/**
 * Settings: pure functions only, so Jest can test them. Reading and writing the file is in
 * settingsStore.ts.
 *
 * Scales belong to pages (Matt, 2026-12-02) and live on the page itself, as a scale note in the
 * bottom bar (pageLayout.ts). The settings file only holds the default for new pages. Files from
 * 0.3.0 also hold per-note scales ("noteScales"); those are ignored.
 */
import type {Unit} from './geometry';

export type Settings = {
  /** What the keypad types in. */
  unit: Unit;
  /** Scale 1:N a page gets the first time ToScale is used on it. */
  defaultScaleN: number;
  /** Prompt after each snapped straight line. */
  autoPrompt: boolean;
};

/**
 * The scales a page can be set to. No custom scale and nothing smaller than 1:50 (Matt,
 * 2026-12-02): 1:100 isn't practical on the Nomad, and with 1:50 as the default a page's drawing
 * only grows when its scale changes, never shrinks so far its labels crowd the lines.
 */
export const SCALE_PRESETS = [1, 2, 5, 10, 20, 30, 48, 50]; // 1:30 added (Matt, 2026-12-02)
// Which of these a page can change to is worked out from its drawing (rescale.checkScale): Matt,
// 2026-12-02, in place of 0.6.5's two presets either way from where the page started.

/** Any scale a page's note can say, including ones from before 0.6.4 (1:100, custom). */
export const MAX_SCALE = 999999;
const FILE_VERSION = 3;

export const DEFAULT_SETTINGS: Settings = {unit: 'ftin', defaultScaleN: 50, autoPrompt: true};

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
    // A default from before 0.6.4 that's no longer offered (1:100, a custom scale) becomes 1:50.
    defaultScaleN: SCALE_PRESETS.includes(raw.defaultScaleN) ? raw.defaultScaleN : DEFAULT_SETTINGS.defaultScaleN,
    autoPrompt: typeof raw.autoPrompt === 'boolean' ? raw.autoPrompt : DEFAULT_SETTINGS.autoPrompt,
  };
}

export function serializeSettings(s: Settings): string {
  return JSON.stringify({version: FILE_VERSION, ...s}, null, 2);
}

/** "1:48", "1:2.5". */
export function scaleText(n: number): string {
  return `1:${Number(n.toFixed(3))}`;
}
