/**
 * The live settings and their file: settings.json in the plugin's own folder. The probe showed
 * that folder needs no permission and survives upgrades (P5). Changes save at once; writes queue,
 * so a quick run of taps can't interleave on disk.
 */
import RNFS from 'react-native-fs';
import {PluginManager} from 'sn-plugin-lib';
import {errorText, log} from './log';
import {DEFAULT_SETTINGS, Settings, parseSettings, serializeSettings} from './settings';

let current: Settings = {...DEFAULT_SETTINGS};
let file: string | null = null;
let writing: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

export function getSettings(): Settings {
  return current;
}

export const settingsStore = {
  get: getSettings,
  subscribe(f: () => void) {
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  },
};

function summary(s: Settings) {
  return {unit: s.unit, defaultScaleN: s.defaultScaleN, draftLabels: s.draftLabels, draftSides: s.draftSides};
}

let reading: Promise<void> | null = null;

/**
 * Resolves once the settings file has been read (or found missing or broken). It is read once, at
 * boot; later calls wait for that read.
 */
export function loadSettings(): Promise<void> {
  reading = reading || readSettings();
  return reading;
}

async function readSettings() {
  try {
    const dir = await PluginManager.getPluginDirPath();
    if (!dir) {
      log('settings.load', {error: 'no plugin folder'});
      return;
    }
    file = `${dir}/settings.json`;
    const found = await RNFS.exists(file);
    current = parseSettings(found ? await RNFS.readFile(file, 'utf8') : null);
    listeners.forEach(f => f());
    log('settings.load', {file, found, ...summary(current)});
  } catch (e) {
    log('settings.load.throw', errorText(e));
  }
}

export function updateSettings(change: (s: Settings) => Settings) {
  current = change(current);
  listeners.forEach(f => f());
  const text = serializeSettings(current);
  const target = file;
  writing = writing.then(async () => {
    if (!target) {
      log('settings.save', {error: 'no file yet'});
      return;
    }
    try {
      await RNFS.writeFile(target, text, 'utf8');
      log('settings.save', summary(current));
    } catch (e) {
      log('settings.save.throw', errorText(e));
    }
  });
}
