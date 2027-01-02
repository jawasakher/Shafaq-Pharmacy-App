import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { prescriptionMultipart, MAX_PRESCRIPTION_BYTES } from '../src/services/prescription-multipart.ts';
import { createPickerUploadLeases } from '../src/services/prescription-picker-cache.ts';

const asset = { uri: 'file:///synthetic/PrivateOriginal.png', name: 'prescription.png', mimeType: 'image/png' };
const syntheticBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
class MockNativeFile {
    constructor(uri) { this.uri = uri; this.exists = true; this.size = syntheticBytes.length; this.type = 'image/png'; }
    get name() { return this.uri.split('/').at(-1); }
    async bytes() { return syntheticBytes; }
}
class MockReactNativeFormData { _parts = []; }

// Use the lockfile-installed SDK 57 patch and serializer, not an imitation of
// the critical native code path. The file constructor itself is a test double.
function loadExpoModule(path, deps = {}) {
    const source = readFileSync(new URL('../node_modules/expo/src/' + path, import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const exports = {};
    const require = key => { if (!(key in deps)) throw Error('Unexpected SDK dependency: ' + key); return deps[key]; };
    new Function('require', 'exports', compiled)(require, exports);
    return exports;
}
const { installFormDataPatch } = loadExpoModule('winter/FormData.ts');
const { convertFormDataAsync } = loadExpoModule('winter/fetch/convertFormData.ts',
    { '../../utils/blobUtils': loadExpoModule('utils/blobUtils.ts') });
installFormDataPatch(MockReactNativeFormData);

test('SDK 57 native serializer rejects old URI part and sends actual File with only anonymized name and original bytes', async () => {
    const original = globalThis.FormData;
    try {
        globalThis.FormData = MockReactNativeFormData;
        const oldBody = new FormData();
        oldBody.append('file', { uri: asset.uri, name: asset.name, type: asset.mimeType });
        await assert.rejects(convertFormDataAsync(oldBody, 'test-boundary'), /Unsupported FormDataPart implementation/);
        const form = prescriptionMultipart(asset, MockNativeFile);
        const [[field, file]] = [...form.entries()];
        assert.equal(field, 'file');
        assert.ok(file instanceof MockNativeFile);
        assert.equal(file.name, 'prescription.png');
        assert.equal(file instanceof Blob, false);
        const result = await convertFormDataAsync(form, 'test-boundary');
        const header = Buffer.from('--test-boundary\r\ncontent-disposition: form-data; name="file"; filename="prescription.png"\r\ncontent-type: image/png\r\n\r\n');
        const trailer = Buffer.from('\r\n--test-boundary--\r\n');
        assert.deepEqual(Buffer.from(result.body), Buffer.concat([header, Buffer.from(syntheticBytes), trailer]));
        assert.ok(!Buffer.from(result.body).includes('PrivateOriginal'));
    } finally { globalThis.FormData = original; }
});

test('web standard FormData preserves exact bytes and anonymized filename', async () => {
    const file = new File([syntheticBytes], 'PrivateOriginal.png', {type: 'image/png'});
    const form = prescriptionMultipart({...asset, webFile: file});
    const part = form.get('file');
    assert.equal(part.name, 'prescription.png');
    assert.equal(part.type, 'image/png');
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), syntheticBytes);
    assert.equal([...form.entries()].length, 1);
});

test('missing, empty, oversized, and mismatched native files fail before request construction', () => {
    const original = globalThis.FormData;
    try {
        globalThis.FormData = MockReactNativeFormData;
        for (const props of [{exists:false}, {size:0}, {size:NaN}, {size:MAX_PRESCRIPTION_BYTES + 1}, {type:'image/jpeg'}, {type:''}]) {
            class Invalid extends MockNativeFile { constructor(uri) { super(uri); Object.assign(this, props); } }
            assert.throws(() => prescriptionMultipart(asset, Invalid));
        }
        assert.throws(() => prescriptionMultipart({...asset, name: 'PrivateOriginal.png'}, MockNativeFile));
        assert.throws(() => prescriptionMultipart({...asset, mimeType: 'image/gif'}, MockNativeFile));
    } finally { globalThis.FormData = original; }
    assert.throws(() => prescriptionMultipart(asset));
    assert.throws(() => prescriptionMultipart({...asset, webFile: new File([], 'empty.png', {type:'image/png'})}));
});

test('native multipart bytes are read under the existing picker cache lease', async () => {
    const original = globalThis.FormData;
    try {
        globalThis.FormData = MockReactNativeFormData;
        const leases = createPickerUploadLeases();
        let allowRead, reading;
        const readStarted = new Promise(resolve => { reading = resolve; });
        const readGate = new Promise(resolve => { allowRead = resolve; });
        class DeferredFile extends MockNativeFile {
            async bytes() { reading(); await readGate; return syntheticBytes; }
        }
        const upload = leases.duringUpload(asset.uri, () => convertFormDataAsync(prescriptionMultipart(asset, DeferredFile)));
        await readStarted;
        let released = false;
        const cleanup = leases.afterUploads(asset.uri, async () => { released = true; });
        await Promise.resolve();
        assert.equal(released, false);
        allowRead();
        await upload;
        await cleanup;
        assert.equal(released, true);
    } finally { globalThis.FormData = original; }
});
