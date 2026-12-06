/** What the plugin view shows. A tiny external store read by App through useSyncExternalStore. */
import type {DraftTool} from './draft';
import type {CardSide, Unit} from './geometry';
import type {PageLine} from './lineOps';
import type {Rect} from './pageLayout';

/**
 * The open page, for the settings card. scaleN is null when the page has no scale note yet
 * (ToScale hasn't used it): it is at the scale last picked, and can always change.
 */
export type Sheet = {
  path: string;
  page: number;
  width: number;
  scaleN: number | null;
  noteRect: Rect | null;
  /** Nothing is drawn on the page, so a used page's scale can change; null while that's checked. */
  empty: boolean | null;
};

/** A page that has been read, as opposed to loading, denied or none. */
export const isSheet = (s: ViewState['sheet']): s is Sheet =>
  typeof s === 'object' && s !== null;

/**
 * What Draft mode's native view is given, made once when Draft opens so it never changes during a
 * session (App memoises the view on it). unit and scaleN are the page's; step is in inches or mm.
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
 * and the TextBox textAlign it will have (0 left, 1 centre, 2 right). `id` is its line's.
 */
export type DraftLabel = {id: number; text: string; left: number; top: number; right: number; bottom: number; align: number};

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
  failed: number;
  labels: DraftLabel[];
  masks: DraftLabel[];
  tool: DraftTool;
  finalizing: boolean;
};

export type Mode = 'idle' | 'prompt' | 'message' | 'settings' | 'draft';

export type ViewState = {
  mode: Mode;
  /** Increments for each new prompt, so the keypad starts empty. */
  promptId: number;
  line: PageLine | null;
  /** Set length keeps the line's end (on a fixed line) and moves its start; else the reverse. */
  keepEnd: boolean;
  /** Fixed when the prompt opens, so the card and Set always agree. */
  unit: Unit;
  scaleN: number;
  /** The page already has a scale note; if not, the first Set adds one. */
  pinned: boolean;
  side: CardSide;
  error: string | null;
  message: string;
  /**
   * The page the settings card is for: 'loading' while it's read, 'denied' if ToScale's permissions
   * were refused, null if there's no page.
   */
  sheet: Sheet | 'loading' | 'denied' | null;
  /** Draft mode (0.9.0), or null when it isn't open. */
  draft: DraftState | null;
};

let state: ViewState = {
  mode: 'idle',
  promptId: 0,
  line: null,
  keepEnd: false,
  unit: 'ftin',
  scaleN: 1,
  pinned: false,
  side: 'bottom',
  error: null,
  message: '',
  sheet: null,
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
