import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownedPickerCacheFile } from '../src/services/prescription-picker-cache.ts';
const root = 'file:///data/user/0/com.shafaq.mobile/cache/';
const name = '4a232e81-c715-48a8-9985-485f801c87ab.png';

test('only an exact UUID image in the app-owned ImagePicker cache is selected', () => {
  const expected = `${root}ImagePicker/${name}`;
  assert.equal(ownedPickerCacheFile(root, expected), expected);
  assert.equal(ownedPickerCacheFile(root.slice(0, -1), expected), expected);
  const ios = 'file:///var/mobile/Containers/Data/Application/ABC/Library/Caches/';
  const iosFile = `${ios}ImagePicker/${name.replace('.png', '.HEIC')}`;
  assert.equal(ownedPickerCacheFile(ios, iosFile), iosFile);
});
test('gallery, provider, other app/cache files and traversal are never selected for deletion', () => {
  for (const uri of [
    `file:///sdcard/DCIM/${name}`, `content://media/external/images/${name}`, `ph://${name}`,
    `file:///data/user/0/another.app/cache/ImagePicker/${name}`, `file:///data/user/0/com.shafaq.mobile/cache-other/ImagePicker/${name}`,
    `${root}${name}`, `${root}ImagePicker/sub/${name}`, `${root}ImagePicker/../${name}`, `${root}ImagePicker/%2e%2e/${name}`,
    `${root}ImagePicker/%2F${name}`, `${root}ImagePicker/${name}?x=1`, `${root}ImagePicker/${name}#fragment`,
    `${root}ImagePicker/actual-user-filename.png`, `${root}ImagePicker/${name.replace('.png','.mp4')}`,
    `https://example.invalid/${name}`, 'blob:example', undefined,
  ]) assert.equal(ownedPickerCacheFile(root, uri), null);
  assert.equal(ownedPickerCacheFile('file://remote.invalid/path/', 'file://remote.invalid/path/ImagePicker/'+name), null);
  assert.equal(ownedPickerCacheFile('file:///', 'file:///ImagePicker/'+name), null);
});

import { createPickerUploadLeases } from '../src/services/prescription-picker-cache.ts';
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => {resolve=a; reject=b;}); return {promise,resolve,reject}; };

test('cleanup waits for every active multipart reader and deduplicates repeated releases', async () => {
  const registry = createPickerUploadLeases(), first = deferred(), second = deferred();
  const uri = `${root}ImagePicker/${name}`;
  const a = registry.duringUpload(uri, () => first.promise);
  const b = registry.duringUpload(uri, () => second.promise);
  let deleted = 0;
  const release = registry.afterUploads(uri, async () => { deleted++; });
  assert.equal(registry.afterUploads(uri, async () => { throw Error('duplicate cleanup'); }), release);
  await assert.rejects(registry.duringUpload(uri, async () => 'must not start'), /discarded/);
  first.resolve('one'); await a; assert.equal(deleted,0);
  second.resolve('two'); await b; await release; assert.equal(deleted,1);
});
test('failed upload leaves image available for retry until explicitly released; deferred discard survives a rejection', async () => {
  const registry = createPickerUploadLeases(), first = deferred();
  const uri = `${root}ImagePicker/${name}`;
  let deleted=0;
  const failure=registry.duringUpload(uri, () => first.promise);
  first.reject(Error('synthetic network failure')); await assert.rejects(failure, /network/);
  assert.equal(deleted,0);
  const retry=deferred(); const retryPromise = registry.duringUpload(uri, () => retry.promise);
  const release = registry.afterUploads(uri, async () => { deleted++; });
  await Promise.resolve(); assert.equal(deleted,0);
  retry.reject(Error('synthetic retry failure')); await assert.rejects(retryPromise,/retry failure/);
  await release; assert.equal(deleted,1);
});
