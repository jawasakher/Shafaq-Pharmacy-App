import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTicketPayload,createMessagePayload,createStatusPayload,isUncertainWrite,supportFingerprint} from '../src/services/support-contract.ts';
test('support request explicitly contains optional own order link and no unrequested medical fields',()=>{
 const general=createTicketPayload('GENERAL',' Test title ',' Synthetic service problem ');
 assert.deepEqual(general,{category:'GENERAL',subject:'Test title',description:'Synthetic service problem'});
 assert.equal(createTicketPayload('ORDER','Test title','Synthetic issue','fixture-id').orderId,'fixture-id');
 assert.throws(()=>createTicketPayload('GENERAL',' ','short'));
 assert.throws(()=>createTicketPayload('GENERAL','test','synthetic','../bad'));
 assert.throws(()=>createTicketPayload('GENERAL','test\nline','synthetic'));
 assert.deepEqual(createTicketPayload('GENERAL','x','a'),{category:'GENERAL',subject:'x',description:'a'});
});
test('support reply/status commands include exact expected version and stable payload fingerprint',()=>{
 assert.deepEqual(createMessagePayload(' Test reply ',3),{message:'Test reply',expectedVersion:3});
 assert.deepEqual(createStatusPayload('RESOLVED',4),{status:'RESOLVED',expectedVersion:4});
 assert.throws(()=>createMessagePayload(' ',1));assert.throws(()=>createStatusPayload('OPEN',2));assert.throws(()=>createMessagePayload('ok',-1));
 assert.notEqual(supportFingerprint('/a','{}'),supportFingerprint('/b','{}'));
 assert.equal(isUncertainWrite(0),true);assert.equal(isUncertainWrite(503),true);assert.equal(isUncertainWrite(409),false);
});
