/**
 * ToScale entry: buttons and listeners. The flow itself is in src/flow.ts.
 * @format
 */
import {AppRegistry, DeviceEventEmitter, Image} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import App from './App';
import {name as appName} from './app.json';
import {onDraftLine, onLife, onMotion, onPenUp, openDraft, openSettings, setLengthFromLasso} from './src/flow';
import {errorText, log} from './src/log';
import {loadSettings} from './src/settingsStore';

/** Toolbar button: Plugins menu > ToScale opens the settings. */
const SETTINGS_BUTTON = 10;
/** Lasso toolbar button: "Set length" for a lassoed straight line. */
const LASSO_BUTTON = 20;
/** Toolbar button: Plugins menu > Draft opens Draft mode (0.9.0). */
const DRAFT_BUTTON = 30;
const icon = Image.resolveAssetSource(require('./assets/icon.png')).uri;

AppRegistry.registerComponent(appName, () => App);
PluginManager.init();
log('boot');
loadSettings();

// Settings open from the note toolbar only (Matt, 2026-12-01), so the config button (the Settings
// row on the Plugins page) is no longer registered.
// showType 1: the host opens the view itself, which keeps the note's pen blocked while it's up.
// With showType 0 plus our own showPluginView (0.3.0), the host's "no UI" signal landed 39 ms after
// ours and switched the pen back on, so taps on the settings card drew dots on the note.
PluginManager.registerButton(1, ['NOTE'], {id: SETTINGS_BUTTON, name: 'ToScale', icon, showType: 1})
  .then(registered => log('setup.button', {registered}))
  .catch(e => log('setup.button.throw', errorText(e)));

// Lasso toolbar: editDataTypes 5 is geometric shapes and 3 is text (PluginButton.d.ts). The note
// app enables the button only when everything lassoed is one of these (0.5.0), so a line lassoed
// with its label still offers it. showType 1, like the settings button, so the host opens the view and
// the pen stays blocked under the card. isHideToolbar hides the lasso toolbar after the press.
PluginManager.registerButton(2, ['NOTE'], {
  id: LASSO_BUTTON,
  name: 'Set length',
  icon,
  editDataTypes: [5, 3],
  isHideToolbar: true,
  showType: 1,
})
  .then(registered => log('setup.lassoButton', {registered}))
  .catch(e => log('setup.lassoButton.throw', errorText(e)));

// Draft mode (0.9.0): showType 1, so the host opens the view and blocks the note's pen; Draft's own
// native view takes the pen instead.
PluginManager.registerButton(1, ['NOTE'], {id: DRAFT_BUTTON, name: 'Draft', icon, showType: 1})
  .then(registered => log('setup.draftButton', {registered}))
  .catch(e => log('setup.draftButton.throw', errorText(e)));

// 0.3.1's lasso probe button (id 90) is simply no longer registered; that removed the config
// button in 0.3.0. Never unregisterButton a button that may be gone: the call never resolves.

PluginManager.registerButtonListener({
  onButtonPress(event) {
    log('button', {id: event.id});
    if (event.id === SETTINGS_BUTTON) {
      openSettings().catch(e => log('settings.throw', errorText(e)));
    } else if (event.id === LASSO_BUTTON) {
      setLengthFromLasso();
    } else if (event.id === DRAFT_BUTTON) {
      openDraft().catch(e => log('draft.throw', errorText(e)));
    }
  },
});

PluginManager.registerEventListener('event_pen_up', 1, {
  onMsg(msg) {
    onPenUp(msg);
  },
});

PluginManager.registerMotionListener(1, {
  onMsg(msg) {
    onMotion(msg);
  },
});

PluginManager.registerPluginLifeListener({
  onMsg(msg) {
    onLife(msg);
  },
});

// Each line Draft mode's native view finishes (DraftView.kt).
DeviceEventEmitter.addListener('ToScaleDraftLine', e => onDraftLine(e));
