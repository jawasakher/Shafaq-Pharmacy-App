// Runs only against an intentionally created, empty, independently marked
// disposable database. Never uses DATABASE_URL or modifies an existing schema.
import { strict as assert } from 'node:assert';
import { readdir, readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { verifyTestDatabaseUrl } from '../src/prisma/test-database-guard.ts';

if (process.env.NODE_ENV !== 'test') throw Error('Test mode required');
const target = await verifyTestDatabaseUrl();
if (target.database !== 'shafaq_currency_upgrade_test') throw Error('Use the dedicated currency upgrade test database');
const pg = new Client({ connectionString: target.url });
await pg.connect();
try {
  const existing = await pg.query("SELECT count(*)::integer AS count FROM pg_tables WHERE schemaname='public'");
  assert.equal(existing.rows[0].count,0,'Refusing to mutate an existing schema');
  const folder = new URL('../prisma/migrations/',import.meta.url);
  const migrations = (await readdir(folder,{withFileTypes:true})).filter(x=>x.isDirectory()).map(x=>x.name).sort();
  const currencyMigration = '20270101121100_explicit_new_lira_units';
  const index = migrations.indexOf(currencyMigration);
  assert.ok(index > 0);
  for (const name of migrations.slice(0,index)) {
    await pg.query(await readFile(new URL(`${name}/migration.sql`,folder),'utf8'));
  }
  // Synthetic old values; no real medical data or cash, no conversion.
  await pg.query(`
    INSERT INTO "User" ("id","phone","role","updatedAt") VALUES ('upgrade-user','+963999000001','CUSTOMER',CURRENT_TIMESTAMP);
    INSERT INTO "Pharmacy" ("id","name","latitude","longitude","approvalStatus","operationalStatus","updatedAt")
      VALUES ('upgrade-pharmacy','Synthetic upgrade fixture',35,35,'APPROVED','OPEN',CURRENT_TIMESTAMP);
    INSERT INTO "Order" ("id","customerId","pharmacyId","status","deliveryAddress","deliveryLatitude","deliveryLongitude","medicineSubtotal","deliveryFee","totalAmount","currency","updatedAt")
      VALUES ('upgrade-order','upgrade-user','upgrade-pharmacy','DELIVERED','Synthetic destination',35,35,10000.25,2500.50,12500.75,'SYP',CURRENT_TIMESTAMP);
    INSERT INTO "OrderItem" ("id","orderId","medicineName","quantity","updatedAt") VALUES ('upgrade-item','upgrade-order','Synthetic manual request',1,CURRENT_TIMESTAMP);
    INSERT INTO "Payment" ("id","orderId","provider","idempotencyKey","amount","currency","status","paidAt","updatedAt")
      VALUES ('upgrade-payment','upgrade-order','SYNTHETIC_ISOLATED_TEST','upgrade-payment-key',12500.75,'SYP','PAID',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
    INSERT INTO "Delivery" ("id","orderId","status","pickupAddress","pickupLatitude","pickupLongitude","dropoffAddress","dropoffLatitude","dropoffLongitude","updatedAt")
      VALUES ('upgrade-delivery','upgrade-order','CASH_PENDING','Synthetic pickup',35,35,'Synthetic dropoff',35,35,CURRENT_TIMESTAMP);
    INSERT INTO "CashCollection" ("id","deliveryId","expectedAmount","receivedAmount","currency","status","updatedAt")
      VALUES ('upgrade-cash','upgrade-delivery',2500.50,1000.25,'SYP','PARTIALLY_PAID',CURRENT_TIMESTAMP);
    INSERT INTO "Prescription" ("id","orderId","status","updatedAt") VALUES ('upgrade-rx','upgrade-order','ACCEPTED',CURRENT_TIMESTAMP);
    INSERT INTO "PrescriptionVersion" ("id","prescriptionId","version","storageKey","originalFileName","mimeType","sizeBytes","uploadedByUserId","status")
      VALUES ('upgrade-rx-version','upgrade-rx',1,'synthetic-file-not-present','synthetic.png','image/png',1,'upgrade-user','ACCEPTED');
  `);
  for (const name of migrations.slice(index)) {
    await pg.query(await readFile(new URL(`${name}/migration.sql`,folder),'utf8'));
  }
  const order=(await pg.query('SELECT "medicineSubtotal"::text, "deliveryFee"::text,"totalAmount"::text,currency,"currencyUnit","pricingCurrencyUnit",status FROM "Order" WHERE id=\'upgrade-order\'')).rows[0];
  assert.deepEqual(order,{medicineSubtotal:'10000.25',deliveryFee:'2500.50',totalAmount:'12500.75',currency:'SYP',currencyUnit:'UNVERIFIED',pricingCurrencyUnit:null,status:'DELIVERED'});
  const payment=(await pg.query('SELECT amount::text,currency,"currencyUnit",status FROM "Payment" WHERE id=\'upgrade-payment\'')).rows[0];
  assert.deepEqual(payment,{amount:'12500.75',currency:'SYP',currencyUnit:'UNVERIFIED',status:'PAID'});
  const cash=(await pg.query('SELECT "expectedAmount"::text,"receivedAmount"::text,currency,"currencyUnit",status FROM "CashCollection" WHERE id=\'upgrade-cash\'')).rows[0];
  assert.deepEqual(cash,{expectedAmount:'2500.50',receivedAmount:'1000.25',currency:'SYP',currencyUnit:'UNVERIFIED',status:'PARTIALLY_PAID'});
  assert.deepEqual((await pg.query('SELECT status,"reviewedAssignmentId" FROM "PrescriptionVersion" WHERE id=\'upgrade-rx-version\'')).rows[0],{status:'ACCEPTED',reviewedAssignmentId:null});
  assert.equal((await pg.query('SELECT COUNT(*)::integer AS count FROM "OrderItemSafetyReview"')).rows[0].count,0);
  assert.deepEqual((await pg.query('SELECT "medicineName","quantity","catalogProductId","catalogSnapshot" FROM "OrderItem" WHERE id=\'upgrade-item\'')).rows[0],{medicineName:'Synthetic manual request',quantity:1,catalogProductId:null,catalogSnapshot:null});
  assert.equal((await pg.query('SELECT COUNT(*)::integer AS count FROM "CatalogProduct"')).rows[0].count,0);
  assert.equal((await pg.query('SELECT COUNT(*)::integer AS count FROM "PharmacyCatalogStock"')).rows[0].count,0);
  assert.equal((await pg.query('SELECT COUNT(*)::integer AS count FROM "ProfessionalVerification"')).rows[0].count,0);
  console.log('PASS: historical amounts, order state and manual item unchanged; no review, catalog identity, stock or license verification fabricated');
} finally { await pg.end(); }
