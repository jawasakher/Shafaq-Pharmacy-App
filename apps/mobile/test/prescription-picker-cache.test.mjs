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
