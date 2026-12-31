/**
 * Return only the exact, SDK-generated UUID image file in the app's own
 * ImagePicker cache subdirectory. Unknown URI shapes are intentionally left
 * alone: a gallery URI, a shared provider, or another app file is never deleted.
 */
export function ownedPickerCacheFile(cacheUri: string, assetUri: string): string | null {
  try {
    const cache = new URL(cacheUri);
    if (cache.protocol !== 'file:' || cache.host || cache.username || cache.password || cache.search || cache.hash ||
        !cache.pathname.startsWith('/') || cache.pathname === '/' || /(?:%2f|%2e|%5c|\\)/i.test(cache.pathname)) return null;
    const directory = `${cache.href.replace(/\/+$/, '')}/ImagePicker/`;
    if (!assetUri.startsWith(directory)) return null;
    const basename = assetUri.slice(directory.length);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:jpe?g|png|webp|heic|heif|gif|bmp|tiff?)$/i.test(basename)) return null;
    return directory + basename;
  } catch { return null; }
}

/** Prevent explicitly requested storage cleanup from unlinking a URI while a multipart upload owns it. */
export function createPickerUploadLeases() {
  const active = new Map<string, Set<Promise<void>>>();
  const releases = new Map<string, Promise<void>>();

  async function duringUpload<T>(uri: string, operation: () => Promise<T>): Promise<T> {
    if (releases.has(uri)) throw new Error('Prescription image was discarded');
    const group = active.get(uri) ?? new Set<Promise<void>>();
    let complete!: () => void;
    const lease = new Promise<void>(resolve => { complete = resolve; });
    group.add(lease);
    active.set(uri, group);
    try { return await operation(); }
    finally {
      group.delete(lease);
      if (!group.size) active.delete(uri);
      complete();
    }
  }

  function afterUploads(uri: string, cleanup: () => Promise<void>): Promise<void> {
    const existing = releases.get(uri);
    if (existing) return existing;
    // Register the release synchronously before allowing any asynchronous cleanup.
    const task = Promise.resolve().then(async () => {
      await Promise.all([...(active.get(uri) ?? [])]);
      await cleanup();
    }).finally(() => { releases.delete(uri); });
    releases.set(uri, task);
    return task;
  }

  return { duringUpload, afterUploads };
}
