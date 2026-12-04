/** What the plugin view shows. A tiny external store read by App through useSyncExternalStore. */
import type {CardSide, Unit} from './geometry';
import type {PageLine} from './lineOps';
import type {Rect} from './pageLayout';
import type {ScaleCheck} from './rescale';

/**
 * The open page, for the settings card. scaleN and origN (the scale it started at) are null when
 * the page has no scale note yet: it is at the default, and started there.
 */
export type Sheet = {
  path: string;
  page: number;
  width: number;
  scaleN: number | null;
  noteRect: Rect | null;
  /**
   * Which scales the page can take (rescale.ts): the presets, plus a custom one once it has been
   * checked; null while they're being worked out.
   */
  checks: Record<number, ScaleCheck> | null;
  /** Text that ink runs through, which stops every rescale. */
  stuck: string | null;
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
  ends: number[];
  inkWidth: number;
};

/** Draft mode's bar: null view while the page is read; lines written, and writes that failed. */
export type DraftState = {view: DraftView | null; lines: number; failed: number};

export type Mode = 'idle' | 'prompt' | 'message' | 'settings' | 'draft';

export type ViewState = {
  mode: Mode;
  /** Increments for each new prompt, so the keypad starts empty. */
  promptId: number;
  line: PageLine | null;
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
