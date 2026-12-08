/** What the plugin view shows. A tiny external store read by App through useSyncExternalStore. */
import type {DraftTool} from './draft';
import type {Unit} from './geometry';

/**
 * What Draft mode's native view is given, made when Draft opens (App memoises the view on it). unit,
 * scaleN and step are the session's, and change with the settings card; step is in inches or mm.
 */
export type DraftView = {
  unit: Unit;
  scaleN: number;
  pxPerMm: number;
  step: number;
  /** The page's straight lines, as x0, y0, x1, y1 in turn: Draft snaps onto them. */
  segs: number[];
  /** Each of those lines' ink width in px, or 0 if unknown (a dashed line's dashes joined up). */
  segW: number[];
  /** Which of those lines Trim may cut (1), not a dashed line or a door's leaf (0). */
  segTrim: number[];
  /** Where the page's doors shut, as x, y in turn: ends to snap to. */
  ends: number[];
  /** The page's circles, as x, y, r and ink width in turn: Draft snaps to them, and Offset copies them. */
  circles: number[];
  inkWidth: number;
};

/**
 * A label of the session, drawn by Draft's view until Done writes it: its text, its box in page px,
 * and the TextBox textAlign it will have (0 left, 1 centre, 2 right). `id` is its line's. A circle's
 * has its leader too, as lines x0, y0, x1, y1 in turn.
 */
export type DraftLabel = {id: number; text: string; left: number; top: number; right: number; bottom: number; align: number; leader?: number[]};

/**
 * The card over Draft's view: its settings card (0.12.0), 'start' when it opened by itself, on a
 * page with no scale note, or 'gear' from the toolbar's gear; 'dim', Dim's keypad (0.13.0);
 * 'array', Array's count (0.14.1); 'rotate', Rotate's angle (0.15.0); or 'corner', Corner's radius
 * or chamfer (0.16.0).
 */
export type DraftCard = 'start' | 'gear' | 'dim' | 'array' | 'rotate' | 'corner';
/**
 * Corner's keypad: whether it's for a chamfer (how far back along each line) or Round's radius; its
 * units (the session's); the size last set, as the keypad showed it, which Set uses again with
 * nothing typed, or null; and whether the card goes at the top, away from the corner.
 */
export type CornerCard = {chamfer: boolean; unit: Unit; last: string | null; top: boolean};

/** Rotate's keypad: whether the card goes at the top, away from the selection. */
export type RotateCard = {top: boolean};

/**
 * Array's keypad: how far apart the copies go, as the drag read ("16in"), its angle in degrees
 * anticlockwise from flat, or null when it's a multiple of 45°, and whether the card goes at the
 * top, away from the selection.
 */
export type ArrayCard = {spacing: string; angle: number | null; top: boolean};

/**
 * Dim's keypad: the label tapped, as it reads; the keypad's units (the label's: ft + in for inches
 * too); what the length is of; and whether the card goes at the top, away from a label low on the page.
 */
export type DimCard = {current: string; unit: Unit; what: 'line' | 'door' | 'polygon' | 'circle'; top: boolean};

/**
 * Why the session's scale can't change now: something is drawn this session ('session'), or the
 * page has a scale note and a drawing ('page'), or that is still being checked ('checking'). null:
 * it can change.
 */
export type ScaleLock = 'session' | 'page' | 'checking' | null;

/**
 * What a drag with Select does to the selection (0.14.0): it moves, or a copy goes there; (0.14.1)
 * it's the spacing for Array's copies; (0.15.0) it's the line Mirror mirrors across. With 'rotate',
 * a tap is the point to turn about.
 */
export type SelectCommand = 'move' | 'copy' | 'array' | 'mirror' | 'rotate';

/**
 * Select's selection, for the bar and Draft's view: how many things, their lines (x0, y0, x1, y1 in
 * turn) and circles (x, y, r) to frame, and the command the next drag carries out, or null.
 */
export type Selection = {count: number; segs: number[]; circles: number[]; command: SelectCommand | null};

export const NO_SELECTION: Selection = {count: 0, segs: [], circles: [], command: null};

/** What the card's Convert line says while it runs. */
export const CONVERTING = 'Converting…';

/**
 * Draft mode's bars: null view while the page is read; lines drawn, trims, and lines or labels Done
 * couldn't write; the session's labels for the view, and the old labels it paints over (of page
 * lines Trim cut, whose new labels Done writes); the toolbar's tool. finalizing: Done was tapped and the
 * session is going into the note.
 */
export type DraftState = {
  view: DraftView | null;
  lines: number;
  circles: number;
  trims: number;
  /** Dim's resizes. */
  dims: number;
  /** Area labels added this session. */
  areas: number;
  /** Select's moves. */
  moves: number;
  /** Lines Trim's Extend extended, and corners Corner made (0.16.0). */
  extended: number;
  corners: number;
  failed: number;
  labels: DraftLabel[];
  masks: DraftLabel[];
  tool: DraftTool;
  finalizing: boolean;
  /** The card over the view, or null. */
  card: DraftCard | null;
  /** Dim's keypad, while card is 'dim'. */
  dim: DimCard | null;
  /** Array's keypad, while card is 'array'. */
  array: ArrayCard | null;
  /** Rotate's keypad, while card is 'rotate'. */
  rotate: RotateCard | null;
  /** Corner's keypad, while card is 'corner'. */
  corner: CornerCard | null;
  /** Mirror flips the selection in place, rather than making a mirrored copy (the bar's toggle). */
  flip: boolean;
  /** Trim extends lines instead (the bar's Trim | Extend). */
  extend: boolean;
  /** Corner chamfers instead of rounding (the bar's Round | Chamfer). */
  chamfer: boolean;
  /** The page had a scale note when Draft opened. */
  noted: boolean;
  scaleLock: ScaleLock;
  /** The card's Convert line: CONVERTING while it runs, then what it did; null before. */
  convert: string | null;
  /** Select's selection. */
  sel: Selection;
};

export type Mode = 'idle' | 'message' | 'draft';

export type ViewState = {
  mode: Mode;
  message: string;
  /** Draft mode, or null when it isn't open. */
  draft: DraftState | null;
};

let state: ViewState = {
  mode: 'idle',
  message: '',
  draft: null,
};
const listeners = new Set<() => void>();

export const store = {
  get: (): ViewState => state,
  set(patch: Partial<ViewState>) {
    state = {...state, ...patch};
    listeners.forEach(f => f());
  },
  subscribe(f: () => void) {
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  },
};
