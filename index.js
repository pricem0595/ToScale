/**
 * ToScale entry: its button and listeners. The flow itself is in src/flow.ts.
 * @format
 */
import {AppRegistry, DeviceEventEmitter, Image} from 'react-native';
import {PluginManager} from 'sn-plugin-lib';
import App from './App';
import {name as appName} from './app.json';
import {
  DRAFT_BUTTON,
  onDraftArea,
  onDraftCorner,
  onDraftDim,
  onDraftExtend,
  onDraftMeasure,
  onDraftLine,
  onDraftTrim,
  onDraftSelect,
  onDraftShape,
  onDraftUndo,
  onLife,
  openDraft,
  openDraftCard,
  setDraftTool,
} from './src/flow';
import {toolNamed} from './src/draft';
import {errorText, log} from './src/log';
import {loadSettings} from './src/settingsStore';

/** The button's icon (0.10.5): a set square with a snap ring on its right angle. */
const icon = Image.resolveAssetSource(require('./assets/draft.png')).uri;

AppRegistry.registerComponent(appName, () => App);
PluginManager.init();
log('boot');
loadSettings();

// ToScale is Draft mode (0.12.0): one button in the note toolbar's Plugins menu, which opens Draft.
// showType 1, so the host opens the view and blocks the note's pen; Draft's own native view takes the
// pen instead. Draft's settings are in its toolbar (the gear).
//
// Earlier buttons are simply no longer registered: the settings button (id 10) and the lasso menu's
// Set length, Set fixed and Unfix (20-22). Never unregisterButton a button that may be gone: the
// call never resolves. 0.10.3-0.11.0 hid this button while ToScale was switched off, and the host
// may keep a button's last state, so it is turned on once registered.
PluginManager.registerButton(1, ['NOTE'], {id: DRAFT_BUTTON, name: 'ToScale', icon, showType: 1})
  .then(registered => {
    log('setup.button', {registered});
    return PluginManager.setButtonState(DRAFT_BUTTON, true);
  })
  .then(state => log('setup.button.on', {state}))
  .catch(e => log('setup.button.throw', errorText(e)));

PluginManager.registerButtonListener({
  onButtonPress(event) {
    log('button', {id: event.id});
    if (event.id === DRAFT_BUTTON) {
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
// Its gear: the settings card.
DeviceEventEmitter.addListener('ToScaleDraftGear', () => openDraftCard());
// Select's taps, boxes, and drags that move or copy the selection (0.14.0).
DeviceEventEmitter.addListener('ToScaleDraftSelect', e => onDraftSelect(e));
// A tap with Dim: the keypad for the label there.
DeviceEventEmitter.addListener('ToScaleDraftDim', e => onDraftDim(e));
// What Measure read: it shows it already; this logs it.
DeviceEventEmitter.addListener('ToScaleDraftMeasure', e => onDraftMeasure(e));
// A tap with Area: the area of the shape there, as a label.
DeviceEventEmitter.addListener('ToScaleDraftArea', e => onDraftArea(e));
// Taps with Trim's Extend, and with Corner (0.16.0).
DeviceEventEmitter.addListener('ToScaleDraftExtend', e => onDraftExtend(e));
DeviceEventEmitter.addListener('ToScaleDraftCorner', e => onDraftCorner(e));
