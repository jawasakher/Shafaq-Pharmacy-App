import {test} from 'node:test';
import assert from 'node:assert/strict';
import {currencyLabel,isNewLira,quoteCurrencyLabel} from '../src/services/currency.ts';
test('explicit new lira only, ambiguous historical amounts never get a new-lira label',()=>{
  assert.equal(isNewLira('SYP','NEW_LIRA'),true);
  assert.equal(isNewLira('SYP'),false);
  assert.equal(isNewLira('SYP','UNVERIFIED'),false);
  assert.equal(isNewLira('USD','NEW_LIRA'),false);
  assert.equal(currencyLabel('SYP','NEW_LIRA'),'ليرة سورية جديدة');
  assert.equal(quoteCurrencyLabel('SYP','NEW_LIRA',null),'وحدة نقدية غير مؤكدة');
  assert.equal(quoteCurrencyLabel('SYP','NEW_LIRA','NEW_LIRA'),'ليرة سورية جديدة');
});
