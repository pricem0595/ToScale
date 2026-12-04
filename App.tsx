/**
 * ToScale's view: the prompt card with its keypad, the settings card, and a message card. The
 * root is transparent so the note stays visible around the card (P4); a tap outside the card
 * closes it.
 *
 * E-ink: black on white, no pressed states or animation, and the prompt card never changes size
 * while open (an error replaces the info line), so each tap is a small partial refresh.
 * @format
 */
import React, {memo, useEffect, useState, useSyncExternalStore} from 'react';
import {PixelRatio, Pressable, StyleSheet, Text, View, requireNativeComponent} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import {distance, formatLength, pxPerMm, pxToLength} from './src/geometry';
import {stepText} from './src/draft';
import {cancel, changePageScale, changePageScaleCustom, closeDraft, closeSettings, convertPageLabels, dismissMessage, submit, toggleDraftLabels} from './src/flow';
import type {LabelKind} from './src/labels';
import {EMPTY_ENTRY, KEY_BACK, KEY_FT, entryText, pressKey} from './src/keypad';
import {SCALE_PRESETS, Settings, customScale, scaleText} from './src/settings';
import {settingsStore, updateSettings} from './src/settingsStore';
import {BAR_TOP, TOOLBAR_LEFT} from './src/pageLayout';
import {NO_PERMISSION} from './src/permissions';
import {DraftView, isSheet, store} from './src/store';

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

/** Digits, '.', ⌫, ft (feet and inches only) and Set, in a calculator layout. */
function Keypad({withFt, onKey, onSet}: {withFt: boolean; onKey: (key: string) => void; onSet: () => void}) {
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
        {withFt ? <Key label="ft" small onPress={() => onKey(KEY_FT)} /> : null}
        <Key label="Set" small primary rows={withFt ? 2 : 3} onPress={onSet} />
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

function PromptCard() {
  const s = useSyncExternalStore(store.subscribe, store.get);
  const [entry, setEntry] = useState(EMPTY_ENTRY);
  useEffect(() => setEntry(EMPTY_ENTRY), [s.promptId]);

  const {unit, scaleN, line} = s;
  const now = line ? formatLength(pxToLength(distance(line.start, line.end), unit, scaleN, pxPerMm(line.pageWidth)), unit) : '';
  const text = entryText(entry, unit);

  const press = (key: string) => {
    if (s.error) {
      store.set({error: null});
    }
    setEntry(e => pressKey(e, key, unit));
  };

  return (
    <View style={[styles.card, {width: CARD_W}]} onStartShouldSetResponder={keepTouch}>
      <View style={styles.header}>
        <Text style={[styles.display, !text && styles.placeholder]} numberOfLines={1}>
          {text || 'type a length'}
        </Text>
        <CloseButton onPress={cancel} />
      </View>
      <Text style={[styles.info, s.error ? styles.error : null]} numberOfLines={1}>
        {s.error || `now ${now} · ${scaleText(scaleN)}`}
      </Text>
      <Keypad withFt={unit === 'ftin'} onKey={press} onSet={() => submit(entry)} />
    </View>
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

const change = (patch: Partial<Settings>) => updateSettings(x => ({...x, ...patch}));

/** Which scale the Custom keypad is setting. */
type CustomFor = 'page' | 'default';

/**
 * The Custom button's keypad: type N for 1:N. For the page, the scale is checked against the
 * drawing like the presets, and a refusal says why on the info line. ✕ goes back to the settings.
 */
function CustomScaleCard({target, onDone}: {target: CustomFor; onDone: () => void}) {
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
    if (target === 'default') {
      change({defaultScaleN: n});
      onDone();
      return;
    }
    const refused = changePageScaleCustom(n);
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
        {error || (target === 'page' ? 'custom scale for this page' : 'custom default for new pages')}
      </Text>
      <Keypad withFt={false} onKey={press} onSet={set} />
    </View>
  );
}

function SettingsCard() {
  const {sheet} = useSyncExternalStore(store.subscribe, store.get);
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const [custom, setCustom] = useState<CustomFor | null>(null);

  const def = settings.defaultScaleN;
  // A page without a scale note is at the default; the grid stays the same size while it loads.
  const ready = isSheet(sheet);
  const page = ready ? sheet.scaleN ?? def : null;
  // A scale is offered only if the page can take it (Matt, 2026-12-02), worked out from the
  // drawing when the card opens (rescale.checkScale).
  const checks = ready ? sheet.checks : null;
  const usable = (n: number) => !!checks && (checks[n] === 'ok' || checks[n] === 'current');
  const pageCaption =
    sheet === 'loading'
      ? 'Reading the page…'
      : sheet === 'denied'
        ? NO_PERMISSION
        : sheet === null
          ? 'Open a note page to set its scale.'
          : !checks
            ? 'Checking which scales this page can take…'
            : sheet.stuck !== null
              ? `A line runs through the text "${sheet.stuck}", so it can't be lifted off to resize the page. ` +
                'Move one of them clear to change the scale.'
              : 'Greyed-out scales would run the drawing off the page, or put text on a line or another label. ' +
                'Picking one resizes the drawing; text keeps its size, and Undo steps back through it.';

  // Every step is an editor edit, so Undo works and no warning is needed (0.6.2).
  const rescale = (n: number) => {
    if (n !== page) {
      changePageScale(n);
    }
  };
  const convert = (to: LabelKind) => convertPageLabels(to);

  if (custom) {
    return <CustomScaleCard target={custom} onDone={() => setCustom(null)} />;
  }
  // The Custom chip shows a scale that isn't a preset (a custom one, or an old preset like 1:20),
  // black like a chosen preset; tapping it still opens the keypad.
  const customChip = (n: number | null, onPress: () => void, disabled = false) => {
    const own = n !== null && !SCALE_PRESETS.includes(n);
    return <Chip label={own ? scaleText(n) : 'Custom'} on={own} disabled={disabled} onPress={onPress} />;
  };

  return (
    <View style={[styles.card, {width: SETTINGS_W}]} onStartShouldSetResponder={keepTouch}>
      <View style={styles.header}>
        <Text style={styles.title}>ToScale</Text>
        <CloseButton onPress={closeSettings} />
      </View>

      <Text style={styles.section}>Scale for this page</Text>
      <View style={styles.grid}>
        {SCALE_PRESETS.map(n => (
          <Chip key={n} label={scaleText(n)} on={page === n} disabled={!usable(n)} onPress={() => rescale(n)} />
        ))}
        {customChip(page, () => setCustom('page'), !checks || !isSheet(sheet) || sheet.stuck !== null)}
      </View>
      <Text style={styles.caption}>{pageCaption}</Text>

      <Text style={styles.section}>Default scale, for new pages</Text>
      <View style={styles.grid}>
        {SCALE_PRESETS.map(n => (
          <Chip key={n} label={scaleText(n)} on={def === n} onPress={() => change({defaultScaleN: n})} />
        ))}
        {customChip(def, () => setCustom('default'))}
      </View>

      <View style={styles.settingRow}>
        <Text style={styles.rowLabel}>Units</Text>
        <Chip label="ft + in" on={settings.unit === 'ftin'} onPress={() => change({unit: 'ftin'})} />
        <Chip label="mm" on={settings.unit === 'mm'} onPress={() => change({unit: 'mm'})} />
      </View>
      <View style={styles.settingRow}>
        <Text style={styles.rowLabel}>Prompt after a snapped line</Text>
        <Chip label="On" on={settings.autoPrompt} onPress={() => change({autoPrompt: true})} />
        <Chip label="Off" on={!settings.autoPrompt} onPress={() => change({autoPrompt: false})} />
      </View>

      <Text style={styles.section}>Convert labels to</Text>
      <View style={styles.row}>
        <Chip label="in" disabled={!ready} onPress={() => convert('in')} />
        <Chip label="ft + in" disabled={!ready} onPress={() => convert('ftin')} />
        <Chip label="mm" disabled={!ready} onPress={() => convert('mm')} />
      </View>
      <Text style={styles.caption}>Rewrites ToScale's dimension labels on this page. Undo reverses each label.</Text>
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

/** The native view, memoised on its props (made once per session), so bar updates never reach it. */
const DraftCanvas = memo(function DraftCanvas({v}: {v: DraftView}) {
  return (
    <NativeDraftView
      style={StyleSheet.absoluteFill}
      unit={v.unit}
      scaleN={v.scaleN}
      pxPerMm={v.pxPerMm}
      step={v.step}
      ends={v.ends}
      inkWidth={v.inkWidth}
      areaRight={TOOLBAR_LEFT}
      areaBottom={BAR_TOP}
      snapDeg={4}
      penOnly
    />
  );
});

function BarButton({label, onPress, on}: {label: string; onPress: () => void; on?: boolean}) {
  return (
    <Pressable style={[styles.barButton, on && styles.chipOn]} onPress={onPress}>
      <Text style={[styles.barButtonText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * Draft mode (0.9.0): the see-through native surface over the page, and a bar across the bottom
 * bar's strip, where nobody draws: Done, Labels, and the scale and length step.
 */
function DraftSurface() {
  const {draft} = useSyncExternalStore(store.subscribe, store.get);
  const settings = useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
  const v = draft ? draft.view : null;
  const parts = v ? [scaleText(v.scaleN), `snaps to ${stepText(v.step, v.unit)}`] : ['Reading the page…'];
  if (draft && draft.lines) {
    parts.push(plural(draft.lines, 'line'));
  }
  if (draft && draft.failed) {
    parts.push(`${draft.failed} not written`);
  }
  return (
    <View style={styles.draftRoot}>
      {v ? <DraftCanvas v={v} /> : null}
      <View style={[styles.draftBar, {top: BAR_TOP / PixelRatio.get(), height: (SCREEN_H - BAR_TOP) / PixelRatio.get()}]}>
        <BarButton label="Done" on onPress={closeDraft} />
        <BarButton label={settings.draftLabels ? 'Labels on' : 'Labels off'} onPress={toggleDraftLabels} />
        <Text style={styles.barInfo} numberOfLines={1}>
          {parts.join(' · ')}
        </Text>
      </View>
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
  const onBackdrop = s.mode === 'prompt' ? cancel : s.mode === 'message' ? dismissMessage : closeSettings;
  const placement =
    s.mode === 'settings' ? styles.atCenter : s.mode === 'prompt' && s.side === 'top' ? styles.atTop : styles.atBottom;
  return (
    <Pressable style={[styles.root, placement]} onPress={onBackdrop}>
      {s.mode === 'prompt' ? <PromptCard /> : null}
      {s.mode === 'message' ? <MessageCard message={s.message} /> : null}
      {s.mode === 'settings' ? <SettingsCard /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: 'transparent', alignItems: 'center', paddingVertical: 48},
  atTop: {justifyContent: 'flex-start'},
  atBottom: {justifyContent: 'flex-end'},
  atCenter: {justifyContent: 'center'},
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
  barButtonText: {fontSize: 20, color: '#000000'},
  barInfo: {flex: 1, fontSize: 18, color: '#000000', marginLeft: 6},
});

export default App;
