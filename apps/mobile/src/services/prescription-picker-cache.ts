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
