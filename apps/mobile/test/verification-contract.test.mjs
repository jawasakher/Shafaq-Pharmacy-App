import {test} from 'node:test';
import assert from 'node:assert/strict';
import {kindForRole,syntheticVerificationPayload,availableVerificationDecisions,verificationDecisionPayload} from '../src/services/verification-contract.ts';
const nonce='f1b26e89-9a8c-40d6-93f5-a281584a8ac1';
test('facility and professional paths are independent, synthetic metadata only and exact expiry',()=>{
 assert.equal(kindForRole('OWNER'),'FACILITY');assert.equal(kindForRole('PHARMACIST'),'PROFESSIONAL');assert.equal(kindForRole('ADMIN'),null);assert.equal(kindForRole('CUSTOMER'),null);
 const payload=syntheticVerificationPayload('PROFESSIONAL','fixture-pharmacy',nonce,7,Date.parse('2027-01-01T00:00:00Z'));
 assert.deepEqual(payload,{kind:'PROFESSIONAL',pharmacyId:'fixture-pharmacy',sourceReference:`SYNTHETIC:UI-${nonce}`,sourceVersion:'TEST-v1',expiresAt:'2027-01-08T00:00:00.000Z'});
 assert.throws(()=>syntheticVerificationPayload('FACILITY','fixture-pharmacy','real-license',30));assert.throws(()=>syntheticVerificationPayload('FACILITY','../invalid',nonce,30));assert.throws(()=>syntheticVerificationPayload('FACILITY','fixture',nonce,365));
});
test('administrator decisions use explicit state and expected version, expired pending cannot be approved',()=>{
 assert.deepEqual(availableVerificationDecisions({status:'PENDING',effectiveStatus:'PENDING'}),['APPROVED','REJECTED']);
 assert.deepEqual(availableVerificationDecisions({status:'APPROVED',effectiveStatus:'APPROVED'}),['REVOKED']);
 assert.deepEqual(availableVerificationDecisions({status:'REVOKED',effectiveStatus:'REVOKED'}),[]);
 assert.throws(()=>verificationDecisionPayload({status:'PENDING',effectiveStatus:'EXPIRED',version:1},'APPROVED'));
 assert.deepEqual(availableVerificationDecisions({status:'PENDING',effectiveStatus:'PENDING',expiresAt:'2026-12-01T00:00:00.000Z'},Date.parse('2027-01-01T00:00:00Z')),['REJECTED']);
 assert.throws(()=>verificationDecisionPayload({status:'APPROVED',effectiveStatus:'APPROVED',version:0},'REVOKED'));
 assert.deepEqual(verificationDecisionPayload({status:'APPROVED',effectiveStatus:'APPROVED',version:3},'REVOKED'),{decision:'REVOKED',expectedVersion:3});
});
