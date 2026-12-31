import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveApiConfig, PRODUCTION_API_URL } from '../src/services/api-config.ts';
import { requestJson } from '../src/services/api-transport.ts';
const base = 'http://127.0.0.1:3000/api/v1';

test('no accidental production fallback or cross-environment URL', () => {
  assert.equal(resolveApiConfig(undefined, undefined, true).url, 'http://localhost:3000/api/v1');
  assert.equal(resolveApiConfig('production', undefined, false).url, PRODUCTION_API_URL);
  for (const [mode, url] of [['test', PRODUCTION_API_URL], ['preview', PRODUCTION_API_URL], ['test', 'https://other.invalid/api/v1'], ['preview', base]]) {
    assert.throws(() => resolveApiConfig(mode, url, false));
  }
  assert.throws(() => resolveApiConfig(undefined, undefined, false));
  assert.throws(() => resolveApiConfig('test', 'http://user:pass@127.0.0.1:3000/api/v1', false));
});
test('auth and multipart boundary preserved; no raw sensitive backend error', async () => {
  const body = new FormData(); body.append('file', new Blob(['synthetic']), 'fixture.txt');
  await assert.rejects(requestJson(base, '/prescriptions', { method: 'POST', token: 'synthetic', body, headers: {'Content-Type':'application/json'} }, async (_, init) => {
    assert.equal(init.headers.get('Authorization'), 'Bearer synthetic');
    assert.equal(init.headers.get('Content-Type'), null);
    return Response.json({message:'private SQL error',code:'FILE_INVALID'}, {status:400});
  }), (error) => error.status === 400 && error.code === 'FILE_INVALID' && !error.message.includes('SQL'));
});
test('cannot send bearer token to another host or outside API path', async () => {
  for (const path of ['https://other.invalid', '//other.invalid', '/../secret', '/%2e%2e/secret', '/\\other.invalid']) {
    await assert.rejects(requestJson(base,path,{token:'synthetic'},async()=>{throw new Error('unexpected fetch')}), error=>error.message.includes('مسار'));
  }
});
test('timeout and network error stay distinct and never retry writes', async () => {
  let calls = 0;
  await assert.rejects(requestJson(base,'/orders',{method:'POST',timeoutMs:10},async (_,init)=>{calls++;return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(new Error('abort')),{once:true}))}), error=>error.code==='TIMEOUT_OR_CANCELLED');
  assert.equal(calls,1);
  await assert.rejects(requestJson(base,'/orders',{},async()=>{throw new Error('network')}),error=>error.code==='NETWORK_ERROR');
});
