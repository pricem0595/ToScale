/** Console lines tagged [ToScale], readable with `npm run logs` (adb logcat, ReactNativeJS tag). */
export function log(tag: string, data?: unknown) {
  let s = '';
  if (data !== undefined) {
    try {
      s = JSON.stringify(data);
    } catch {
      s = String(data);
    }
  }
  if (s.length > 2000) {
    s = s.slice(0, 2000) + '...';
  }
  console.log(`[ToScale] ${tag} ${s}`);
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
