/**
 * What the keypad has typed, and what it means. Pure, so Jest tests it (__tests__/keypad.test.ts).
 *
 * Feet and inches (Matt, 2026-12-01): type 10, tap ft, type 6.5, tap Set → 10 ft 6.5 in. A number
 * with no ft after it is inches, so 126 + Set is 126 in. No fractions. In mm there is no ft key.
 */
import type {ParseResult, Unit} from './geometry';

export type Entry = {
  /** The feet part once ft has been tapped, as typed; null before that. */
  ft: string | null;
  /** The number being typed: inches (or mm), or the feet before ft is tapped. */
  rest: string;
};

export const EMPTY_ENTRY: Entry = {ft: null, rest: ''};
export const MAX_PART_LENGTH = 6;
export const KEY_BACK = 'back';
export const KEY_FT = 'ft';

const NUMBER = /^(\d+(\.\d*)?|\.\d+)$/;

function positiveNumber(s: string): number | null {
  if (!NUMBER.test(s)) {
    return null;
  }
  const v = parseFloat(s);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** The entry after one key: a digit, '.', KEY_FT or KEY_BACK. Keys that don't apply are ignored. */
export function pressKey(e: Entry, key: string, unit: Unit): Entry {
  if (key === KEY_BACK) {
    if (e.rest) {
      return {...e, rest: e.rest.slice(0, -1)};
    }
    // Backspace right after ft undoes the ft: "10 ft" goes back to "10".
    return e.ft !== null ? {ft: null, rest: e.ft} : e;
  }
  if (key === KEY_FT) {
    if (unit !== 'ftin' || e.ft !== null || positiveNumber(e.rest) === null) {
      return e;
    }
    return {ft: e.rest, rest: ''};
  }
  if (e.rest.length >= MAX_PART_LENGTH) {
    return e;
  }
  if (key === '.') {
    if (e.rest.includes('.')) {
      return e;
    }
    return {...e, rest: e.rest === '' ? '0.' : e.rest + '.'};
  }
  if (/^\d$/.test(key)) {
    return {...e, rest: e.rest === '0' ? key : e.rest + key};
  }
  return e;
}

/** What the card's display shows, e.g. "10 ft 6.5 in", "126 in", "250 mm"; "" when empty. */
export function entryText(e: Entry, unit: Unit): string {
  if (unit === 'mm') {
    return e.rest ? `${e.rest} mm` : '';
  }
  const parts: string[] = [];
  if (e.ft !== null) {
    parts.push(`${e.ft} ft`);
  }
  if (e.rest) {
    parts.push(`${e.rest} in`);
  }
  return parts.join(' ');
}

/** The typed length in the unit's base: inches for ft + in, millimetres for mm. */
export function entryValue(e: Entry, unit: Unit): ParseResult {
  if (e.ft === null && e.rest === '') {
    return {ok: false, reason: 'empty'};
  }
  const rest = e.rest === '' ? 0 : NUMBER.test(e.rest) ? parseFloat(e.rest) : NaN;
  const ft = e.ft === null ? 0 : NUMBER.test(e.ft) ? parseFloat(e.ft) : NaN;
  if (!Number.isFinite(rest) || !Number.isFinite(ft)) {
    return {ok: false, reason: 'invalid'};
  }
  const value = unit === 'ftin' ? ft * 12 + rest : rest;
  return value > 0 ? {ok: true, value} : {ok: false, reason: 'zero'};
}
