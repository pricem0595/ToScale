/**
 * Asking for ToScale's file permissions (Matt, 2026-12-03).
 *
 * The Nomad grants none of a plugin's declared permissions on install and nothing asks for them,
 * so until the user found the Permissions page ToScale silently did nothing (0.7.7). Each entry
 * point now checks first, and the buttons ask for what's missing, as
 * docs.supernote.com/en/plugin-base/permission recommends: "Allow this time only" lasts until the
 * plugin closes, so one check at startup isn't enough. ToScale reads the note (FILE:READ: getElements, getLassoElements) and edits it
 * (FILE:WRITE). Its settings file is in the plugin's own folder, which needs neither.
 *
 * No sn-plugin-lib import: the host's calls are passed in, so Jest tests this
 * (__tests__/permissions.test.ts).
 */

export const FILE_READ = 'plugin.permission.FILE:READ';
export const FILE_WRITE = 'plugin.permission.FILE:WRITE';
/** In the order they're asked for. Each must also be in PluginConfig's uses-permissions. */
export const NEEDED = [FILE_READ, FILE_WRITE];

const WHERE = "Allow ToScale's permissions in Settings > Apps > Plugins.";

/**
 * requestPermission's desc. The host shows it only once a permission has been refused, in place of
 * the body of its "go to Settings" prompt, so it says where as well as why.
 */
export const WHY: Record<string, string> = {
  [FILE_READ]: `ToScale reads the lines and labels on the page to measure them. ${WHERE}`,
  [FILE_WRITE]: `ToScale resizes lines and writes their labels on the page. ${WHERE}`,
};

/** What ToScale says when it can't work for lack of permission. */
export const NO_PERMISSION = `ToScale needs permission to read and edit this note. ${WHERE}`;

export type PermissionAPI = {
  hasPermission(permission: string): Promise<number>;
  requestPermission(permission: string, desc?: string): Promise<number>;
};

/**
 * hasPermission gives 0 (not granted) or 1 (granted; 2, always, in the native typings).
 * requestPermission gives 1 (this time only), 2 (always), 0 (don't allow) or -1 (cancelled).
 */
const granted = (n: unknown) => typeof n === 'number' && n >= 1;

/**
 * `ensure(ask)` resolves true once every permission is granted. With `ask`, it asks for any that
 * aren't; without, it only checks. The host shows the dialog only while a ToScale view is open
 * (0.7.8 on the Nomad): a request made after a snapped line showed nothing and waited, keeping
 * every later line ignored, until the settings button's request showed the dialog and answered
 * both. So the buttons ask (the host has opened the view by then) and a snapped line only checks.
 * If the calls themselves fail (a host without them), ToScale carries on as before.
 */
export function permissionGate(
  api: PermissionAPI,
  log: (tag: string, data?: unknown) => void,
) {
  return async function ensure(ask: boolean): Promise<boolean> {
    try {
      const missing: string[] = [];
      for (const p of NEEDED) {
        if (!granted(await api.hasPermission(p))) {
          missing.push(p);
        }
      }
      if (!missing.length) {
        return true;
      }
      if (!ask) {
        log('permission.missing', {missing});
        return false;
      }
      for (const p of missing) {
        const result = await api.requestPermission(p, WHY[p]);
        log('permission.ask', {permission: p, result});
        if (!granted(result)) {
          return false;
        }
      }
      return true;
    } catch (e) {
      log('permission.throw', e instanceof Error ? e.message : String(e));
      return true;
    }
  };
}
