/**
 * ToScale's view: Draft mode (its native surface, toolbar and bar), Draft's settings card with the
 * Custom scale keypad, Dim's keypad, and a message card. The root is transparent so the note stays visible around
 * them (P4); a tap outside a card closes it.
 *
 * E-ink: black on white, no pressed states or animation, and a card never changes size while open
 * (an error replaces the info line), so each tap is a small partial refresh.
 * @format
 */
import React, {memo, useState, useSyncExternalStore} from 'react';
import {Image, PixelRatio, Pressable, StyleSheet, Text, View, requireNativeComponent} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import {DraftTool, stepText} from './src/draft';
import {
  closeDraft,
  closeDraftCard,
  convertDraftLabels,
  cycleDraftSides,
  deleteSelection,
  dismissMessage,
  pickDraftScale,
  setArrayCount,
  setCornerChamfer,
  setCornerSize,
  setDimLength,
  setRotateAngle,
  setTrimExtend,
  toggleMirrorFlip,
  setDraftUnit,
  setSelectCommand,
  toggleDraftLabels,
} from './src/flow';
import type {LabelKind} from './src/labels';
import {EMPTY_ENTRY, KEY_BACK, KEY_FT, entryText, pressKey} from './src/keypad';
import {SCALE_PRESETS, customScale, scaleText} from './src/settings';
import {settingsStore} from './src/settingsStore';
import {BAR_TOP, TOOLBAR_LEFT} from './src/pageLayout';
import {ArrayCard, CONVERTING, CornerCard, DimCard, DraftLabel, DraftState, DraftView, SelectCommand, Selection, store} from './src/store';

// The prompt card at 75% of 0.6.1's size (Matt, 2026-12-02): keys about 5 mm tall on the Nomad.
const KEY_W = 72;
const KEY_H = 60;
const GAP = 3;
const PAD = 9;
const CARD_W = 4 * (KEY_W + 2 * GAP) + 2 * PAD + 4;
const CHIP_W = 112;
const CHIP_H = 64;
const GRID_W = 5 * (CHIP_W + 2 * GAP);
const SETTINGS_W = GRID_W + 2 * PAD + 4;

/** Stop taps on the card's own padding from reaching the root, where they would close it. */
const keepTouch = () => true;

const noop = () => {};

type KeyProps = {label: string; onPress: () => void; wide?: boolean; rows?: number; primary?: boolean; small?: boolean};

function Key({label, onPress, wide, rows = 1, primary, small}: KeyProps) {
  const size = {
    width: wide ? 2 * KEY_W + 2 * GAP : KEY_W,
    height: rows * KEY_H + (rows - 1) * 2 * GAP,
  };
  return (
    <Pressable style={[styles.key, size, primary && styles.keyPrimary]} onPress={onPress}>
      <Text style={[styles.keyText, small && styles.keySmall, primary && styles.keyPrimaryText]}>{label}</Text>
    </Pressable>
  );
}

/** A key of its own in the keypad's ft slot: Rotate's ⟳, black while it's on. */
type KeypadExtra = {label: string; on: boolean; onPress: () => void};

/**
 * Digits, '.', ⌫, ft (feet and inches only) or an `extra` key, and Set, in a calculator layout:
 * Dim's lengths, Custom scale and Array's count without ft, Rotate's angle with ⟳.
 */
function Keypad({withFt, onKey, onSet, extra}: {withFt: boolean; onKey: (key: string) => void; onSet: () => void; extra?: KeypadExtra}) {
  const digit = (d: string) => <Key key={d} label={d} onPress={() => onKey(d)} />;
  return (
    <View style={styles.row}>
      <View>
        <View style={styles.row}>{['7', '8', '9'].map(digit)}</View>
        <View style={styles.row}>{['4', '5', '6'].map(digit)}</View>
        <View style={styles.row}>{['1', '2', '3'].map(digit)}</View>
        <View style={styles.row}>
          <Key label="0" wide onPress={() => onKey('0')} />
          {digit('.')}
        </View>
      </View>
      <View>
        <Key label="⌫" onPress={() => onKey(KEY_BACK)} />
        {withFt ? <Key label="ft" small onPress={() => onKey(KEY_FT)} /> : extra ? <Key label={extra.label} primary={extra.on} onPress={extra.onPress} /> : null}
        <Key label="Set" small primary rows={withFt || extra ? 2 : 3} onPress={onSet} />
      </View>
    </View>
  );
}

function CloseButton({onPress}: {onPress: () => void}) {
  return (
    <Pressable style={styles.close} onPress={onPress} hitSlop={8}>
      <Text style={styles.closeText}>✕</Text>
    </Pressable>
  );
}

type ChipProps = {label: string; on?: boolean; onPress?: () => void; wide?: boolean; disabled?: boolean};

function Chip({label, on, onPress, wide, disabled}: ChipProps) {
  const width = wide ? 2 * CHIP_W + 2 * GAP : CHIP_W;
  return (
    <Pressable
      style={[styles.chip, {width}, on && styles.chipOn, disabled && styles.chipDisabled]}
      onPress={onPress}
      disabled={disabled}>
      <Text style={[styles.chipText, on && styles.chipTextOn, disabled && styles.chipTextDisabled]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * The Custom button's keypad: type N for 1:N, the session's scale. A refusal says why on the info
 * line. ✕ goes back to the settings.
 */
function CustomScaleCard({onDone}: {onDone: () => void}) {
  const [entry, setEntry] = useState(EMPTY_ENTRY);
  const [error, setError] = useState<string | null>(null);
  const press = (key: string) => {
    setError(null);
    setEntry(e => pressKey(e, key, 'mm')); // the mm keypad: digits and '.', no ft
  };
  const set = () => {
    if (!entry.rest) {
      setError('Type a scale');
      return;
    }
    const n = customScale(entry.rest);
    if (n === null) {
      setError('Not a scale');
      return;
    }
    const refused = pickDraftScale(n);
    if (refused) {
      setError(refused);
    } else {
      onDone();
    }
  };
  return (
    <View style={[styles.card, {width: CARD_W}]} onStartShouldSetResponder={keepTouch}>
      <View style={styles.header}>
        <Text style={[styles.display, !entry.rest && styles.placeholder]} numberOfLines={1}>
          {entry.rest ? `1:${entry.rest}` : 'type N for 1:N'}
        </Text>
        <CloseButton onPress={onDone} />
      </View>
      <Text style={[styles.info, error ? styles.error : null]} numberOfLines={1}>
        {error || 'custom scale for this page'}
      </Text>
      <Keypad withFt={false} onKey={press} onSet={set} />
    </View>
  );
}

const KIND_CHIPS: {kind: LabelKind; label: string}[] = [
  {kind: 'in', label: 'in'},
  {kind: 'ftin', label: 'ft + in'},
  {kind: 'mm', label: 'mm'},
];

/**
 * Draft's settings card (0.12.0), over its locked view: the session's scale (the page's, which Done
 * writes on it), the units, and Convert labels. It opens from the toolbar's gear, and by itself with
 * a Start button on a page with no scale note, at the scale last picked (Matt, 2026-12-06).
 */
function DraftSettingsCard({draft, scaleN}: {draft: DraftState; scaleN: number}) {
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const [custom, setCustom] = useState(false);
  if (custom) {
    return <CustomScaleCard onDone={() => setCustom(false)} />;
  }
  const lock = draft.scaleLock;
  const working = draft.convert === CONVERTING;
  const now = scaleText(scaleN);
  const scaleCaption =
    lock === 'checking'
      ? 'Checking the page…'
      : lock === 'page'
        ? `This page has a drawing, so it stays at ${now}. Start a new page for another scale.`
        : lock === 'session'
          ? `You've drawn at ${now}, so the scale stays. Undo everything to change it.`
          : draft.noted
            ? 'The page is empty, so its scale can still change. New pages start at the scale you pick.'
            : "This page has no scale yet: pick one before you draw. It's written on the page at Done. New pages start at the scale you pick.";
  // The Custom chip shows a scale that isn't a preset (a custom one, or an old preset like 1:20),
  // black like a chosen preset; tapping it still opens the keypad, which says why it can't change.
  const own = !SCALE_PRESETS.includes(scaleN);
  return (
    <View style={[styles.card, {width: SETTINGS_W}]} onStartShouldSetResponder={keepTouch}>
      <View style={styles.header}>
        <Text style={styles.title}>ToScale</Text>
        <CloseButton onPress={closeDraftCard} />
      </View>

      <Text style={styles.section}>Scale for this page</Text>
      <View style={styles.grid}>
        {SCALE_PRESETS.map(n => (
          <Chip key={n} label={scaleText(n)} on={scaleN === n} disabled={working || (!!lock && scaleN !== n)} onPress={() => pickDraftScale(n)} />
        ))}
        <Chip label={own ? now : 'Custom'} on={own} disabled={working || (!!lock && !own)} onPress={() => setCustom(true)} />
      </View>
      <Text style={[styles.caption, styles.twoLines]}>{scaleCaption}</Text>

      <View style={styles.settingRow}>
        <Text style={styles.rowLabel}>Units</Text>
        <Chip label="ft + in" on={settings.unit === 'ftin'} disabled={working} onPress={() => setDraftUnit('ftin')} />
        <Chip label="mm" on={settings.unit === 'mm'} disabled={working} onPress={() => setDraftUnit('mm')} />
      </View>
      <Text style={styles.caption}>New lines measure in these. Labels already placed keep theirs.</Text>

      <Text style={styles.section}>Convert labels to</Text>
      <View style={styles.row}>
        {KIND_CHIPS.map(k => (
          <Chip key={k.kind} label={k.label} disabled={working} onPress={() => convertDraftLabels(k.kind)} />
        ))}
      </View>
      <Text style={[styles.caption, styles.twoLines]}>
        {draft.convert || "Rewrites ToScale's labels on this page, and this session's. In the note, Undo reverses each page label."}
      </Text>

      <View style={styles.footer}>
        <Key label={draft.card === 'start' ? 'Start' : 'Close'} small primary wide onPress={working ? noop : closeDraftCard} />
      </View>
    </View>
  );
}

/** What Dim's keypad sets, on its info line. */
const DIM_WHAT: Record<DimCard['what'], string> = {
  line: 'new length',
  door: 'new door width',
  polygon: 'new side: the polygon scales',
  circle: 'new diameter',
};

/**
 * Dim's keypad (0.13.0), over the locked view: type the new length for the label tapped, in its
 * units (ft and in for an inch label too: 126 is 126 in, 10 ft 6 is 10ft 6in), and Set. The display
 * shows what the label reads until something is typed. A refusal says why on the info line.
 */
function DimKeypadCard({dim}: {dim: DimCard}) {
  const [entry, setEntry] = useState(EMPTY_ENTRY);
  const [error, setError] = useState<string | null>(null);
  const press = (key: string) => {
    setError(null);
    setEntry(e => pressKey(e, key, dim.unit));
  };
  const set = () => {
    setDimLength(entry).then(why => setError(why));
  };
  const typed = entryText(entry, dim.unit);
  return (
    <View style={[styles.card, {width: CARD_W}]} onStartShouldSetResponder={keepTouch}>
      <View style={styles.header}>
        <Text style={[styles.display, !typed && styles.placeholder]} numberOfLines={1}>
          {typed || `now ${dim.current}`}
        </Text>
        <CloseButton onPress={closeDraftCard} />
      </View>
      <Text style={[styles.info, error ? styles.error : null]} numberOfLines={1}>
        {error || DIM_WHAT[dim.what]}
      </Text>
      <Keypad withFt={dim.unit === 'ftin'} onKey={press} onSet={set} />
    </View>
  );
}

/**
 * Array's keypad (0.14.1), over the locked view once the spacing is dragged: how many copies, not
 * counting the original, and Set. A refusal (too many for the page, say) says why on the info line.
 */
function ArrayKeypadCard({array}: {array: ArrayCard}) {
  const [entry, setEntry] = useState(EMPTY_ENTRY);
  const [error, setError] = useState<string | null>(null);
  const press = (key: string) => {
    setError(null);
    setEntry(e => pressKey(e, key, 'mm'));
  };
  const set = () => {
    setArrayCount(entry).then(why => setError(why));
  };
  return (
    <View style={[styles.card, {width: CARD_W}]} onStartShouldSetResponder={keepTouch}>
      <View style={styles.header}>
        <Text style={[styles.display, !entry.rest && styles.placeholder]} numberOfLines={1}>
          {entry.rest ? `${entry.rest} ${entry.rest === '1' ? 'copy' : 'copies'}` : 'How many copies?'}
        </Text>
        <CloseButton onPress={closeDraftCard} />
      </View>
      <Text style={[styles.info, error ? styles.error : null]} numberOfLines={1}>
        {error || `${array.spacing} apart${array.angle === null ? '' : ` at ${array.angle}°`}`}
      </Text>
      <Keypad withFt={false} onKey={press} onSet={set} />
    </View>
  );
}

/**
 * Rotate's keypad (0.15.0), over the locked view once the point to turn about is tapped: the angle
 * in degrees, anticlockwise unless ⟳ is on, and Set. A refusal says why on the info line.
 */
function RotateKeypadCard() {
  const [entry, setEntry] = useState(EMPTY_ENTRY);
  const [clockwise, setClockwise] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const press = (key: string) => {
    setError(null);
    setEntry(e => pressKey(e, key, 'mm'));
  };
  const turn = () => {
    setError(null);
    setClockwise(c => !c);
  };
  const set = () => {
    setRotateAngle(entry, clockwise).then(why => setError(why));
  };
  const way = clockwise ? 'clockwise' : 'anticlockwise';
  return (
    <View style={[styles.card, {width: CARD_W}]} onStartShouldSetResponder={keepTouch}>
      <View style={styles.header}>
        <Text style={[styles.display, !entry.rest && styles.placeholder]} numberOfLines={1}>
          {entry.rest ? `${entry.rest}° ${way}` : `Angle, ${way}`}
        </Text>
        <CloseButton onPress={closeDraftCard} />
      </View>
      <Text style={[styles.info, error ? styles.error : null]} numberOfLines={1}>
        {error || 'About the point tapped; ⟳ clockwise'}
      </Text>
      <Keypad withFt={false} onKey={press} onSet={set} extra={{label: '⟳', on: clockwise, onPress: turn}} />
    </View>
  );
}

/**
 * Corner's keypad (0.16.0), over the locked view once a corner is tapped (its two lines framed):
 * Round's radius, or for Chamfer how far back along each line, in the session's units; 0 for a sharp
 * corner. Set with nothing typed uses the size last set. A refusal says why on the info line.
 */
function CornerKeypadCard({corner}: {corner: CornerCard}) {
  const [entry, setEntry] = useState(EMPTY_ENTRY);
  const [error, setError] = useState<string | null>(null);
  const press = (key: string) => {
    setError(null);
    setEntry(e => pressKey(e, key, corner.unit));
  };
  const set = () => {
    setCornerSize(entry).then(why => setError(why));
  };
  const typed = entryText(entry, corner.unit);
  const what = corner.chamfer ? 'Chamfer' : 'Radius';
  return (
    <View style={[styles.card, {width: CARD_W}]} onStartShouldSetResponder={keepTouch}>
      <View style={styles.header}>
        <Text style={[styles.display, !typed && styles.placeholder]} numberOfLines={1}>
          {typed ? `${what} ${typed}` : corner.last ? `${what} ${corner.last}` : what}
        </Text>
        <CloseButton onPress={closeDraftCard} />
      </View>
      <Text style={[styles.info, error ? styles.error : null]} numberOfLines={1}>
        {error || (corner.last ? 'Set uses it again; 0 for sharp' : corner.chamfer ? 'Back along each line; 0 for sharp' : '0 for a sharp corner')}
      </Text>
      <Keypad withFt={corner.unit === 'ftin'} onKey={press} onSet={set} />
    </View>
  );
}

function MessageCard({message}: {message: string}) {
  return (
    <View style={[styles.card, {width: CARD_W}]} onStartShouldSetResponder={keepTouch}>
      <Text style={styles.message}>{message}</Text>
      <View style={styles.footer}>
        <Key label="OK" small primary wide onPress={dismissMessage} />
      </View>
    </View>
  );
}

/** Draft mode's native drawing surface (android/.../draft/DraftView.kt). */
const NativeDraftView: any = requireNativeComponent('ToScaleDraftView');

/** The Nomad screen's height in px; the bar covers the bottom bar's strip below BAR_TOP. */
const SCREEN_H = 1872;

/** The Nomad screen's width in px; the toolbar covers the note toolbar's strip right of TOOLBAR_LEFT. */
const SCREEN_W = 1404;

/** Draft's tools, top down. Icons are drawn at TOOL_ICON_PX, shown pixel for pixel. */
const DRAFT_TOOLS: {tool: DraftTool; label: string; icon: number}[] = [
  {tool: 'line', label: 'Line', icon: require('./assets/tool-line.png')},
  {tool: 'dashed', label: 'Dashed', icon: require('./assets/tool-dashed.png')},
  {tool: 'rect', label: 'Rect', icon: require('./assets/tool-rect.png')},
  {tool: 'polygon', label: 'Polygon', icon: require('./assets/tool-polygon.png')},
  {tool: 'circle', label: 'Circle', icon: require('./assets/tool-circle.png')},
  {tool: 'door', label: 'Door', icon: require('./assets/tool-door.png')},
  {tool: 'offset', label: 'Offset', icon: require('./assets/tool-offset.png')},
  {tool: 'trim', label: 'Trim', icon: require('./assets/tool-trim.png')},
  {tool: 'dim', label: 'Dim', icon: require('./assets/tool-dim.png')},
  {tool: 'measure', label: 'Measure', icon: require('./assets/tool-measure.png')},
  {tool: 'area', label: 'Area', icon: require('./assets/tool-area.png')},
  {tool: 'select', label: 'Select', icon: require('./assets/tool-select.png')},
  {tool: 'corner', label: 'Corner', icon: require('./assets/tool-corner.png')},
];
const TOOL_ICON_PX = 54;
/**
 * Each tool's box in screen px, framed when in use: the strip's width inside its 2 dp border, the
 * note toolbar's spacing. The native view draws the frame and takes the taps (TOOL_RECTS), so a
 * tool changes at once even while JS waits on the note.
 */
const TOOL_W = 92;
const TOOL_H = 104;
const TOOL_LEFT = 1310;
const TOOL_TOP = 15;
const TOOL_STEP = TOOL_H + 8;
const TOOL_RECTS = DRAFT_TOOLS.flatMap((_, i) => [TOOL_LEFT, TOOL_TOP + i * TOOL_STEP, TOOL_LEFT + TOOL_W, TOOL_TOP + i * TOOL_STEP + TOOL_H]);

/**
 * Undo, under the tools past a rule, as the note toolbar keeps its Undo apart from its pens. The
 * native view takes its taps and greys it while there's nothing to undo.
 */
const UNDO_TOP = TOOL_TOP + DRAFT_TOOLS.length * TOOL_STEP + 24;
const UNDO_RECT = [TOOL_LEFT, UNDO_TOP, TOOL_LEFT + TOOL_W, UNDO_TOP + TOOL_H];
const UNDO_ICON = require('./assets/tool-undo.png');

/** How far Dim's keypad keeps off the page's top, or the bar, in dp. */
const DIM_CARD_INSET = 24;

/** The gear (0.12.0), under Undo: the settings card. The native view takes its taps too. */
const GEAR_TOP = UNDO_TOP + TOOL_STEP;
const GEAR_RECT = [TOOL_LEFT, GEAR_TOP, TOOL_LEFT + TOOL_W, GEAR_TOP + TOOL_H];
const GEAR_ICON = require('./assets/tool-settings.png');

/**
 * The native view, memoised on its props (the view, which changes only with the settings card; the
 * session's labels, which it draws until Done writes them, and the old labels it paints over; the
 * Polygon tool's side count; Select's selection, which it frames, and the command a drag carries
 * out (Corner's two lines, framed while its keypad is up); Trim's Extend; the lock; and fast
 * e-ink), so the bar's counts never reach it. Locked while the settings card
 * is up, and once Done is tapped: lines drawn then would not be written. The e-ink service's fast
 * mode is off while the card is up, so it refreshes as the card always did.
 */
const DraftCanvas = memo(function DraftCanvas(p: {v: DraftView; labels: DraftLabel[]; masks: DraftLabel[]; sides: number; sel: Selection; extend: boolean; locked: boolean; fast: boolean}) {
  const {v, labels, masks, sides, sel, extend, locked, fast} = p;
  return (
    <NativeDraftView
      style={StyleSheet.absoluteFill}
      locked={locked}
      extend={extend}
      selSegs={sel.segs}
      selCircles={sel.circles}
      command={sel.command || ''}
      fastInk={fast}
      sides={sides}
      circles={v.circles}
      labels={labels}
      masks={masks}
      toolRects={TOOL_RECTS}
      undoRect={UNDO_RECT}
      gearRect={GEAR_RECT}
      unit={v.unit}
      scaleN={v.scaleN}
      pxPerMm={v.pxPerMm}
      step={v.step}
      segs={v.segs}
      segW={v.segW}
      segTrim={v.segTrim}
      ends={v.ends}
      inkWidth={v.inkWidth}
      areaRight={TOOLBAR_LEFT}
      areaBottom={BAR_TOP}
      snapDeg={4}
      penOnly
    />
  );
});

/** A button in Draft's bar; `narrow` for Select's commands, so they and the info line fit. */
function BarButton({label, onPress, on, narrow}: {label: string; onPress: () => void; on?: boolean; narrow?: boolean}) {
  return (
    <Pressable style={[styles.barButton, narrow && styles.barButtonNarrow, on && styles.chipOn]} onPress={onPress}>
      <Text style={[styles.barButtonText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Select's commands, as the bar names them. */
const COMMAND_NAMES: Record<SelectCommand, string> = {move: 'Move', copy: 'Copy', array: 'Array', mirror: 'Mirror', rotate: 'Rotate'};

/** What the bar says while Select is the tool (0.14.0), in place of the counts. */
function selectText(sel: Selection): string {
  if (!sel.count) {
    return 'Tap lines or circles, or drag a box round them';
  }
  if (sel.command === 'move') {
    return 'Drag to move';
  }
  if (sel.command === 'copy') {
    return 'Drag to copy';
  }
  if (sel.command === 'array') {
    return 'Drag the spacing';
  }
  if (sel.command === 'mirror') {
    return 'Drag the mirror line';
  }
  if (sel.command === 'rotate') {
    return 'Tap the point to turn about';
  }
  return `${sel.count} selected`;
}

/**
 * Draft's toolbar (0.11.0), over the note toolbar's strip, whose buttons don't reach the note while
 * Draft's view is open: the tools' icons and names, Undo, and the gear (0.12.0). It takes no
 * touches: the native view above it takes the taps and frames the tool in use, as the note toolbar
 * frames its own.
 */
const DraftToolbar = memo(function DraftToolbar() {
  const r = PixelRatio.get();
  return (
    <View pointerEvents="none" style={[styles.toolbar, {left: TOOLBAR_LEFT / r, width: (SCREEN_W - TOOLBAR_LEFT) / r, height: BAR_TOP / r}]}>
      {DRAFT_TOOLS.map((t, i) => (
        <View
          key={t.tool}
          style={[styles.tool, {left: (TOOL_LEFT - TOOLBAR_LEFT) / r, top: (TOOL_TOP + i * TOOL_STEP) / r, width: TOOL_W / r, height: TOOL_H / r}]}>
          <Image source={t.icon} style={{width: TOOL_ICON_PX / r, height: TOOL_ICON_PX / r}} />
          <Text style={styles.toolText}>{t.label}</Text>
        </View>
      ))}
      <View style={[styles.toolRule, {left: (TOOL_LEFT + 16 - TOOLBAR_LEFT) / r, top: (UNDO_TOP - 16) / r, width: (TOOL_W - 32) / r, height: 2 / r}]} />
      <View style={[styles.tool, {left: (TOOL_LEFT - TOOLBAR_LEFT) / r, top: UNDO_TOP / r, width: TOOL_W / r, height: TOOL_H / r}]}>
        <Image source={UNDO_ICON} style={{width: TOOL_ICON_PX / r, height: TOOL_ICON_PX / r}} />
        <Text style={styles.toolText}>Undo</Text>
      </View>
      <View style={[styles.tool, {left: (TOOL_LEFT - TOOLBAR_LEFT) / r, top: GEAR_TOP / r, width: TOOL_W / r, height: TOOL_H / r}]}>
        <Image source={GEAR_ICON} style={{width: TOOL_ICON_PX / r, height: TOOL_ICON_PX / r}} />
        <Text style={styles.toolText}>Settings</Text>
      </View>
    </View>
  );
});

/**
 * Draft mode (0.9.0): the see-through native surface over the page, a bar across the bottom bar's
 * strip, where nobody draws (Done, Labels, and the scale and length step), a toolbar over the note
 * toolbar's strip (0.11.0), and a card when one is up, over a backdrop that takes every other
 * touch: the settings (0.12.0), centred on the page area, or Dim's keypad (0.13.0).
 */
function DraftSurface() {
  const {draft} = useSyncExternalStore(store.subscribe, store.get);
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const v = draft ? draft.view : null;
  const parts = v ? [scaleText(v.scaleN), `snaps to ${stepText(v.step, v.unit)}`] : ['Reading the page…'];
  if (draft && draft.lines) {
    parts.push(plural(draft.lines, 'line'));
  }
  if (draft && draft.circles) {
    parts.push(plural(draft.circles, 'circle'));
  }
  if (draft && draft.trims) {
    parts.push(plural(draft.trims, 'trim'));
  }
  if (draft && draft.dims) {
    parts.push(`${draft.dims} resized`);
  }
  if (draft && draft.moves) {
    parts.push(`${draft.moves} moved`);
  }
  if (draft && draft.extended) {
    parts.push(`${draft.extended} extended`);
  }
  if (draft && draft.corners) {
    parts.push(plural(draft.corners, 'corner'));
  }
  if (draft && draft.areas) {
    parts.push(plural(draft.areas, 'area'));
  }
  if (draft && draft.failed) {
    parts.push(`${draft.failed} not written`);
  }
  const finalizing = !!(draft && draft.finalizing);
  const card = draft && draft.card && v ? draft : null;
  // Select's commands, in the bar while something is selected (0.14.0): all six in place of the
  // counts, or once one is armed, it alone (with Mirror's toggle) and what to do next (0.15.0).
  const sel = draft && draft.tool === 'select' ? draft.sel : null;
  const picking = !!(sel && sel.count && !sel.command);
  const armed = sel && sel.count && sel.command ? sel.command : null;
  // Extend and Corner say what to tap in place of the counts (0.16.0).
  const how = !v || !draft ? null : draft.tool === 'trim' && draft.extend ? "Tap near a line's end to extend it" : draft.tool === 'corner' ? 'Tap where two lines meet, or would' : null;
  const r = PixelRatio.get();
  // The toolbar under the native view, which draws the tool frame over it and takes its taps.
  return (
    <View style={styles.draftRoot}>
      <DraftToolbar />
      {v && draft ? (
        <DraftCanvas v={v} labels={draft.labels} masks={draft.masks} sides={settings.draftSides} sel={draft.sel} extend={draft.extend} locked={finalizing || !!card} fast={!card} />
      ) : null}
      <View style={[styles.draftBar, {top: BAR_TOP / r, height: (SCREEN_H - BAR_TOP) / r}]}>
        <BarButton label={finalizing ? 'Finalizing' : 'Done'} on onPress={closeDraft} />
        <BarButton label={settings.draftLabels ? 'Labels on' : 'Labels off'} onPress={finalizing ? noop : toggleDraftLabels} />
        {draft && draft.tool === 'polygon' ? <BarButton label={`${settings.draftSides} sides`} onPress={finalizing ? noop : cycleDraftSides} /> : null}
        {draft && draft.tool === 'trim' ? (
          <>
            <BarButton label="Trim" narrow on={!draft.extend} onPress={finalizing ? noop : () => setTrimExtend(false)} />
            <BarButton label="Extend" narrow on={draft.extend} onPress={finalizing ? noop : () => setTrimExtend(true)} />
          </>
        ) : null}
        {draft && draft.tool === 'corner' ? (
          <>
            <BarButton label="Round" narrow on={!draft.chamfer} onPress={finalizing ? noop : () => setCornerChamfer(false)} />
            <BarButton label="Chamfer" narrow on={draft.chamfer} onPress={finalizing ? noop : () => setCornerChamfer(true)} />
          </>
        ) : null}
        {picking ? (
          <>
            {(['move', 'copy', 'array', 'mirror', 'rotate'] as SelectCommand[]).map(c => (
              <BarButton key={c} label={COMMAND_NAMES[c]} narrow onPress={finalizing ? noop : () => setSelectCommand(c)} />
            ))}
            <BarButton label="Delete" narrow onPress={finalizing ? noop : deleteSelection} />
          </>
        ) : armed && draft ? (
          <>
            <BarButton label={COMMAND_NAMES[armed]} narrow on onPress={finalizing ? noop : () => setSelectCommand(armed)} />
            {armed === 'mirror' ? <BarButton label={draft.flip ? 'Flip in place' : 'Keep original'} onPress={finalizing ? noop : toggleMirrorFlip} /> : null}
          </>
        ) : null}
        {picking ? null : (
          <Text style={styles.barInfo} numberOfLines={1}>
            {sel && v ? selectText(sel) : how || parts.join(' · ')}
          </Text>
        )}
      </View>
      {card && v && card.card === 'corner' && card.corner ? (
        // Corner's keypad on the half of the page away from the corner.
        <Pressable
          style={[styles.cardLayer, card.corner.top ? styles.atTop : styles.atBottom, {paddingVertical: DIM_CARD_INSET, paddingRight: (SCREEN_W - TOOLBAR_LEFT) / r, paddingBottom: (SCREEN_H - BAR_TOP) / r + DIM_CARD_INSET}]}
          onPress={closeDraftCard}>
          <CornerKeypadCard corner={card.corner} />
        </Pressable>
      ) : card && v && card.card === 'rotate' && card.rotate ? (
        // Rotate's keypad on the half of the page away from the selection.
        <Pressable
          style={[styles.cardLayer, card.rotate.top ? styles.atTop : styles.atBottom, {paddingVertical: DIM_CARD_INSET, paddingRight: (SCREEN_W - TOOLBAR_LEFT) / r, paddingBottom: (SCREEN_H - BAR_TOP) / r + DIM_CARD_INSET}]}
          onPress={closeDraftCard}>
          <RotateKeypadCard />
        </Pressable>
      ) : card && v && card.card === 'array' && card.array ? (
        // Array's keypad on the half of the page away from the selection.
        <Pressable
          style={[styles.cardLayer, card.array.top ? styles.atTop : styles.atBottom, {paddingVertical: DIM_CARD_INSET, paddingRight: (SCREEN_W - TOOLBAR_LEFT) / r, paddingBottom: (SCREEN_H - BAR_TOP) / r + DIM_CARD_INSET}]}
          onPress={closeDraftCard}>
          <ArrayKeypadCard array={card.array} />
        </Pressable>
      ) : card && v && card.card === 'dim' && card.dim ? (
        // Dim's keypad on the half of the page away from the label, so what changes stays in view.
        <Pressable
          style={[styles.cardLayer, card.dim.top ? styles.atTop : styles.atBottom, {paddingVertical: DIM_CARD_INSET, paddingRight: (SCREEN_W - TOOLBAR_LEFT) / r, paddingBottom: (SCREEN_H - BAR_TOP) / r + DIM_CARD_INSET}]}
          onPress={closeDraftCard}>
          <DimKeypadCard dim={card.dim} />
        </Pressable>
      ) : card && v ? (
        <Pressable style={[styles.cardLayer, {paddingRight: (SCREEN_W - TOOLBAR_LEFT) / r, paddingBottom: (SCREEN_H - BAR_TOP) / r}]} onPress={closeDraftCard}>
          <DraftSettingsCard draft={card} scaleN={v.scaleN} />
        </Pressable>
      ) : null}
    </View>
  );
}

function App(): React.JSX.Element | null {
  const s = useSyncExternalStore(store.subscribe, store.get);
  if (s.mode === 'draft') {
    return <DraftSurface />;
  }
  if (s.mode === 'idle') {
    // Normally the view is closed in idle. If the host ever shows it anyway, the pen is blocked
    // and Back doesn't close plugin views, so a tap anywhere must close it.
    return <Pressable style={styles.root} onPress={() => PluginManager.closePluginView()} />;
  }
  return (
    <Pressable style={[styles.root, styles.atBottom]} onPress={dismissMessage}>
      <MessageCard message={s.message} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: 'transparent', alignItems: 'center', paddingVertical: 48},
  atTop: {justifyContent: 'flex-start'},
  atBottom: {justifyContent: 'flex-end'},
  cardLayer: {...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent'},
  card: {backgroundColor: '#ffffff', borderColor: '#000000', borderWidth: 2, padding: PAD},
  header: {flexDirection: 'row', alignItems: 'center', marginHorizontal: GAP},
  display: {flex: 1, fontSize: 28, color: '#000000'},
  placeholder: {color: '#9a9a9a', fontSize: 22},
  close: {width: 40, height: 40, alignItems: 'center', justifyContent: 'center'},
  closeText: {fontSize: 26, color: '#000000'},
  info: {height: 24, fontSize: 17, color: '#000000', marginHorizontal: GAP, marginBottom: GAP},
  error: {fontWeight: '700'},
  row: {flexDirection: 'row'},
  key: {margin: GAP, borderColor: '#000000', borderWidth: 2, alignItems: 'center', justifyContent: 'center'},
  keyPrimary: {backgroundColor: '#000000'},
  keyText: {fontSize: 26, color: '#000000'},
  keySmall: {fontSize: 20},
  keyPrimaryText: {color: '#ffffff', fontWeight: '700'},
  title: {flex: 1, fontSize: 30, fontWeight: '700', color: '#000000'},
  section: {fontSize: 22, fontWeight: '700', color: '#000000', marginHorizontal: GAP, marginTop: 16, marginBottom: 2},
  caption: {fontSize: 20, color: '#000000', marginHorizontal: GAP, marginTop: 2},
  /** Two lines high whatever it says, so the card keeps its size as the text changes. */
  twoLines: {minHeight: 52},
  grid: {flexDirection: 'row', flexWrap: 'wrap', width: GRID_W},
  settingRow: {flexDirection: 'row', alignItems: 'center', marginTop: 12},
  rowLabel: {flex: 1, fontSize: 22, fontWeight: '700', color: '#000000', marginHorizontal: GAP},
  chip: {margin: GAP, height: CHIP_H, borderColor: '#000000', borderWidth: 2, alignItems: 'center', justifyContent: 'center'},
  chipOn: {backgroundColor: '#000000'},
  chipDisabled: {borderColor: '#9a9a9a'},
  chipText: {fontSize: 24, color: '#000000'},
  chipTextOn: {color: '#ffffff', fontWeight: '700'},
  chipTextDisabled: {color: '#9a9a9a'},
  message: {fontSize: 24, color: '#000000', marginHorizontal: GAP, marginBottom: 12},
  footer: {flexDirection: 'row', justifyContent: 'flex-end'},
  draftRoot: {flex: 1, backgroundColor: 'transparent'},
  draftBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderTopColor: '#000000',
    borderTopWidth: 2,
    paddingHorizontal: PAD,
  },
  barButton: {height: 40, minWidth: 110, marginRight: 8, paddingHorizontal: 10, borderColor: '#000000', borderWidth: 2, alignItems: 'center', justifyContent: 'center'},
  barButtonNarrow: {minWidth: 72, paddingHorizontal: 8, marginRight: 6},
  barButtonText: {fontSize: 20, color: '#000000'},
  barInfo: {flex: 1, fontSize: 18, color: '#000000', marginLeft: 6},
  toolbar: {
    position: 'absolute',
    top: 0,
    alignItems: 'center',
    paddingTop: 8,
    backgroundColor: '#ffffff',
    borderLeftColor: '#000000',
    borderLeftWidth: 2,
  },
  tool: {position: 'absolute', alignItems: 'center', justifyContent: 'center'},
  toolRule: {position: 'absolute', backgroundColor: '#000000'},
  toolText: {fontSize: 11, color: '#000000', marginTop: 1},
});

export default App;
