import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOrderItems, selectedCatalogProduct, validateCatalogSelections, parseStockUpdate } from '../src/services/catalog-contract.ts';
const synthetic = {id:'synthetic-id',tradeName:'Synthetic fixture A',genericName:'Fixture only',strength:'10 test units',dosageForm:'test form',packageDescription:'test package',availability:'UNKNOWN'};

test('catalog choice and manual items preserve independent identity and original payload for older draft',()=>{
  const selected=selectedCatalogProduct(synthetic);
  const names=['manual fixture',selected.name];
  assert.match(selected.name,/test form/);
  assert.deepEqual(buildOrderItems(names,[null,selected]),[{medicineName:'manual fixture',quantity:1},{medicineName:synthetic.tradeName,quantity:1,catalogProductId:synthetic.id}]);
  assert.deepEqual(buildOrderItems(['original request']),[{medicineName:'original request',quantity:1}]);
  assert.equal(validateCatalogSelections(names,[selected,null]),false);
  assert.throws(()=>buildOrderItems(names,[null]));
  assert.throws(()=>buildOrderItems(names,[null,{...selected,id:'../unexpected'}]));
});

test('stock update supports unknown/no-count and Arabic digits but never contradictory or unsafe quantities',()=>{
  assert.deepEqual(parseStockUpdate('AVAILABLE','١٢',2),{availability:'AVAILABLE',quantity:12,expectedVersion:2});
  assert.deepEqual(parseStockUpdate('UNKNOWN','',0),{availability:'UNKNOWN',quantity:null,expectedVersion:0});
  assert.deepEqual(parseStockUpdate('OUT_OF_STOCK','0',9),{availability:'OUT_OF_STOCK',quantity:0,expectedVersion:9});
  for (const [state, quantity, version] of [['AVAILABLE','0',1],['OUT_OF_STOCK','1',1],['OUT_OF_STOCK','',1],['UNKNOWN','1',1],['AVAILABLE','-1',1],['AVAILABLE','1.1',1],['AVAILABLE','2147483648',1],['AVAILABLE','2',-1],['AVAILABLE','2',2147483647]]) assert.throws(()=>parseStockUpdate(state,quantity,version));
});
