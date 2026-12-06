/**
 * ToScale entry: buttons and listeners. The flow itself is in src/flow.ts.
 * @format
 */
import {AppRegistry, DeviceEventEmitter, Image} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import App from './App';
import {name as appName} from './app.json';
import {
  DRAFT_BUTTON,
  SET_FIXED_BUTTON,
  SET_LENGTH_BUTTON,
  UNFIX_BUTTON,
  onDraftLine,
  onDraftTrim,
  onDraftShape,
  onDraftUndo,
  onLife,
  openDraft,
  openSettings,
  setFixedFromLasso,
  setDraftTool,
  setLengthFromLasso,
  startWatching,
  unfixFromLasso,
} from './src/flow';
import {toolNamed} from './src/draft';
import {errorText, log} from './src/log';
import {loadSettings} from './src/settingsStore';

/** Toolbar button: Plugins menu > ToScale opens the settings. */
const SETTINGS_BUTTON = 10;
const icon = Image.resolveAssetSource(require('./assets/icon.png')).uri;
/** Draft's own icon (0.10.5): a set square with a snap ring on its right angle. */
const draftIcon = Image.resolveAssetSource(require('./assets/draft.png')).uri;

AppRegistry.registerComponent(appName, () => App);
PluginManager.init();
log('boot');
const settingsRead = loadSettings();

// Settings open from the note toolbar only (Matt, 2026-12-01), so the config button (the Settings
// row on the Plugins page) is no longer registered.
// showType 1: the host opens the view itself, which keeps the note's pen blocked while it's up.
// With showType 0 plus our own showPluginView (0.3.0), the host's "no UI" signal landed 39 ms after
// ours and switched the pen back on, so taps on the settings card drew dots on the note.
PluginManager.registerButton(1, ['NOTE'], {id: SETTINGS_BUTTON, name: 'ToScale', icon, showType: 1})
  .then(registered => log('setup.button', {registered}))
  .catch(e => log('setup.button.throw', errorText(e)));

// Lasso toolbar (the ⋯ menu): Set length, Set fixed and Unfix (0.10.0). editDataTypes 5 is
// geometric shapes and 3 is text (PluginButton.d.ts): the note app enables a button only when
// everything lassoed is one of these (0.5.0), so a line lassoed with its label or anchor still
// offers it. showType 1, like the settings button, so the host opens the view and the pen stays
// blocked under the card. isHideToolbar hides the lasso toolbar after the press. After each lasso
// ToScale turns off the buttons that don't fit the line (flow.ts); a button that's off isn't listed.
// With ToScale switched off in its settings, all three are off and the pen isn't watched.
const lassoButtons = [
  [SET_LENGTH_BUTTON, 'Set length'],
  [SET_FIXED_BUTTON, 'Set fixed'],
  [UNFIX_BUTTON, 'Unfix'],
].map(([id, name]) =>
  PluginManager.registerButton(2, ['NOTE'], {id, name, icon, editDataTypes: [5, 3], isHideToolbar: true, showType: 1})
    .then(registered => log('setup.lassoButton', {id, registered}))
    .catch(e => log('setup.lassoButton.throw', {id, error: errorText(e)})),
);

// Draft mode (0.9.0): showType 1, so the host opens the view and blocks the note's pen; Draft's own
// native view takes the pen instead. Hidden while ToScale is off, like the lasso buttons.
const draftButton = PluginManager.registerButton(1, ['NOTE'], {id: DRAFT_BUTTON, name: 'Draft', icon: draftIcon, showType: 1})
  .then(registered => log('setup.draftButton', {registered}))
  .catch(e => log('setup.draftButton.throw', errorText(e)));

// Once the buttons are registered and the settings read: if ToScale is on, the pen listener (every
// pen lift, for the lasso buttons) is registered; each button is shown or hidden to match (flow.ts).
Promise.all([...lassoButtons, draftButton, settingsRead]).then(startWatching);

// 0.3.1's lasso probe button (id 90) is simply no longer registered; that removed the config
// button in 0.3.0. Never unregisterButton a button that may be gone: the call never resolves.

PluginManager.registerButtonListener({
  onButtonPress(event) {
    log('button', {id: event.id});
    if (event.id === SETTINGS_BUTTON) {
      openSettings().catch(e => log('settings.throw', errorText(e)));
    } else if (event.id === SET_LENGTH_BUTTON) {
      setLengthFromLasso();
    } else if (event.id === SET_FIXED_BUTTON) {
      setFixedFromLasso();
    } else if (event.id === UNFIX_BUTTON) {
      unfixFromLasso();
    } else if (event.id === DRAFT_BUTTON) {
      openDraft().catch(e => log('draft.throw', errorText(e)));
    }
  },
});

PluginManager.registerPluginLifeListener({
  onMsg(msg) {
    onLife(msg);
  },
});

// Each line Draft mode's native view finishes (DraftView.kt).
DeviceEventEmitter.addListener('ToScaleDraftLine', e => onDraftLine(e));
// Its Undo button: it has taken the last line or trim back already.
DeviceEventEmitter.addListener('ToScaleDraftUndo', e => onDraftUndo(e));
// Each trim it makes: it shows it already.
DeviceEventEmitter.addListener('ToScaleDraftTrim', e => onDraftTrim(e));
// Each rectangle, polygon, circle or offset copy it makes: it shows it already.
DeviceEventEmitter.addListener('ToScaleDraftShape', e => onDraftShape(e));
// Each tool picked in its toolbar, which it frames itself.
DeviceEventEmitter.addListener('ToScaleDraftTool', e => setDraftTool(toolNamed(e && e.tool)));
