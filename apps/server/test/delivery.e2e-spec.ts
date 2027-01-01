import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomInt } from 'node:crypto';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { verifyFixtureFacility, verifyFixtureProfessional } from './fixtures/verified-professional.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';

describe('Delivery API lifecycle and permissions (isolated synthetic database)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;
  let sessions: AuthSessionService;
  const phone = () => '+96399' + randomInt(1_000_000,9_999_999);
  const api = (path: string) => '/api/v1' + path;
  const token = (raw: string) => 'Bearer ' + raw;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OTP_DELIVERY).useClass(TestOtpDeliveryService).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist:true, transform:true }));
    await app.init();
    prisma = app.get(PrismaService);
    sessions = app.get(AuthSessionService);
  });
  afterAll(async () => { await app?.close(); });

  async function actor(role: 'CUSTOMER'|'OWNER'|'DRIVER'|'PHARMACIST') {
    const user = await prisma.user.create({ data:{phone:phone(),role} });
    const auth = role === 'CUSTOMER' ? await sessions.createCustomerSession(user.id) : await sessions.createInternalSession(user.id);
    return { user, auth:token(auth.token) };
  }

  it('creates offers, assigns exactly one driver, enforces pharmacy handover/OTP/cash, and never leaks other deliveries', async () => {
    const owner=await actor('OWNER'), outsider=await actor('OWNER'), customer=await actor('CUSTOMER'), otherCustomer=await actor('CUSTOMER');
    const driverA=await actor('DRIVER'), driverB=await actor('DRIVER'), unapproved=await actor('DRIVER');
    const a=await prisma.driver.create({data:{userId:driverA.user.id,approvalStatus:'APPROVED',availability:'AVAILABLE'}});
    const b=await prisma.driver.create({data:{userId:driverB.user.id,approvalStatus:'APPROVED',availability:'AVAILABLE'}});
    await prisma.driver.create({data:{userId:unapproved.user.id,availability:'AVAILABLE'}});
    const pharmacy=await prisma.pharmacy.create({data:{name:'Synthetic delivery test pharmacy',address:'Synthetic pickup',latitude:35.5,longitude:35.7,approvalStatus:'APPROVED',operationalStatus:'OPEN'}});
    await prisma.pharmacyMember.create({data:{userId:owner.user.id,pharmacyId:pharmacy.id,role:'OWNER',status:'ACTIVE'}});
    await verifyFixtureFacility(prisma, pharmacy.id, owner.user.id);
    const order=await prisma.order.create({data:{customerId:customer.user.id,pharmacyId:pharmacy.id,status:'READY_FOR_PICKUP',
      deliveryAddress:'Synthetic destination',deliveryLatitude:35.51,deliveryLongitude:35.71,medicineSubtotal:125,deliveryFee:75,totalAmount:200,currencyUnit:'NEW_LIRA',pricingCurrencyUnit:'NEW_LIRA',
      payments:{create:{status:'PAID',paidAt:new Date(),idempotencyKey:'synthetic-delivery-happy',provider:'SYNTHETIC_ISOLATED_TEST',amount:200,currency:'SYP',currencyUnit:'NEW_LIRA'}},
      assignments:{create:{pharmacyId:pharmacy.id,status:'ACTIVE'}}}});
    // Synthetic historical dispatch fixture has an explicitly recorded pharmacy review.
    const staff=await actor('PHARMACIST');
    await prisma.pharmacyMember.create({data:{userId:staff.user.id,pharmacyId:pharmacy.id,role:'PHARMACIST',status:'ACTIVE'}});
    await verifyFixtureProfessional(prisma, pharmacy.id, staff.user.id);
    const assigned=await prisma.pharmacyAssignment.findFirstOrThrow({where:{orderId:order.id,status:'ACTIVE'}});
    const item=await prisma.orderItem.create({data:{orderId:order.id,medicineName:'Synthetic delivery product',quantity:1,status:'AVAILABLE',unitPrice:125,totalPrice:125}});
    await prisma.orderItemSafetyReview.create({data:{orderItemId:item.id,assignmentId:assigned.id,reviewerId:staff.user.id,
      decision:'NON_PRESCRIPTION',revision:1,productName:'Synthetic product',strength:'TEST',dosageForm:'TEST',packageDescription:'TEST',evidenceReference:'SYNTHETIC FIXTURE ONLY'}});
    const get=(path:string,auth:string)=>request(app.getHttpServer()).get(api(path)).set('Authorization',auth);
    const post=(path:string,auth:string,body:object={})=>request(app.getHttpServer()).post(api(path)).set('Authorization',auth).send(body);
    const dispatch='/pharmacy-delivery/orders/'+order.id+'/dispatch';
    await post(dispatch,outsider.auth).expect(404);
    await post(dispatch,driverA.auth).expect(403);
    await get('/driver/offers',unapproved.auth).expect(403);
    const payment=await prisma.payment.findFirstOrThrow({where:{orderId:order.id}});
    await prisma.payment.update({where:{id:payment.id},data:{amount:1}});
    await post(dispatch,owner.auth).expect(409);
    expect(await prisma.delivery.count({where:{orderId:order.id}})).toBe(0);
    await prisma.payment.update({where:{id:payment.id},data:{amount:200,currency:'USD'}});
    await post(dispatch,owner.auth).expect(409);
    await prisma.payment.update({where:{id:payment.id},data:{currency:'SYP'}});
    await prisma.payment.update({where:{id:payment.id},data:{currencyUnit:'UNVERIFIED'}});
    await post(dispatch,owner.auth).expect(409);
    await prisma.payment.update({where:{id:payment.id},data:{currencyUnit:'NEW_LIRA'}});
    const created=await post(dispatch,owner.auth).expect(200);
    const id=created.body.data.id as string;
    expect(created.body.data.offerCount).toBeGreaterThanOrEqual(2);
    const repeated=await post(dispatch,owner.auth).expect(200);
    expect(repeated.body.data.id).toBe(id);
    const offersA=await get('/driver/offers',driverA.auth).expect(200);
    const offerA=offersA.body.data.find((x:any)=>x.deliveryId===id);
    const offerB=(await get('/driver/offers',driverB.auth).expect(200)).body.data.find((x:any)=>x.deliveryId===id);
    expect(offerA.delivery.order).toEqual({id:order.id});
    expect(offerA.delivery).not.toHaveProperty('dropoffAddress');
    await post('/driver/offers/'+offerA.id+'/accept',driverB.auth).expect(404);
    const results=await Promise.all([
      post('/driver/offers/'+offerA.id+'/accept',driverA.auth),
      post('/driver/offers/'+offerB.id+'/accept',driverB.auth),
    ]);
    expect(results.map(x=>x.status).sort()).toEqual([200,409]);
    const [winner,loser,winnerId,loserId]=results[0].status===200
      ?[driverA,driverB,a.id,b.id]:[driverB,driverA,b.id,a.id];
    expect((await prisma.driver.findUniqueOrThrow({where:{id:winnerId}})).availability).toBe('BUSY');
    expect((await prisma.driver.findUniqueOrThrow({where:{id:loserId}})).availability).toBe('AVAILABLE');
    expect((await get('/driver/active',winner.auth).expect(200)).body.data.id).toBe(id);
    expect((await get('/driver/active',loser.auth).expect(200)).body.data).toBeNull();
    await post('/driver/availability',winner.auth,{availability:'AVAILABLE'}).expect(409);
    await post('/driver/availability',loser.auth,{availability:'BUSY'}).expect(400);
    const prefix='/driver/deliveries/'+id;
    await post(prefix+'/pickup',winner.auth).expect(409);
    await post(prefix+'/complete',winner.auth,{receivedAmount:75,currencyUnit:'NEW_LIRA'}).expect(409);
    await post(prefix+'/status',loser.auth,{status:'GOING_TO_PHARMACY'}).expect(404);
    await post(prefix+'/status',winner.auth,{status:'GOING_TO_PHARMACY'}).expect(200);
    await post(prefix+'/status',winner.auth,{status:'ARRIVED_AT_PHARMACY'}).expect(200);
    await post(prefix+'/pickup',winner.auth).expect(409);
    const handover='/pharmacy-delivery/orders/'+order.id+'/handover';
    await post(handover,outsider.auth).expect(404);
    await post(handover,owner.auth).expect(200);
    await post(prefix+'/pickup',winner.auth).expect(200);
    await post(prefix+'/status',winner.auth,{status:'ON_THE_WAY'}).expect(200);
    await post('/driver/location',winner.auth,{latitude:35.52,longitude:35.72}).expect(200);
    const tracking='/customer-delivery/orders/'+order.id;
    await get(tracking,otherCustomer.auth).expect(404);
    expect((await get(tracking,customer.auth).expect(200)).body.data.delivery.currentLocations).toHaveLength(1);
    await post(prefix+'/status',winner.auth,{status:'ARRIVING_SOON'}).expect(200);
    await post(prefix+'/status',winner.auth,{status:'OTP_PENDING'}).expect(200);
    const issue='/customer-delivery/deliveries/'+id+'/otp';
    await post(issue,otherCustomer.auth).expect(404);
    const first=(await post(issue,customer.auth).expect(200)).body.data.otp;
    const second=(await post(issue,customer.auth).expect(200)).body.data.otp;
    const hashes=await prisma.deliveryOtp.findMany({where:{deliveryId:id}});
    expect(hashes.some(x=>x.otpHash===first||x.otpHash===second)).toBe(false);
    expect(hashes.filter(x=>x.status==='ACTIVE')).toHaveLength(1);
    const incorrect=second==='000000'?'000001':'000000';
    await post(prefix+'/otp/verify',winner.auth,{otp:incorrect}).expect(400);
    expect((await prisma.deliveryOtp.findFirstOrThrow({where:{deliveryId:id,status:'ACTIVE'}})).attemptCount).toBe(1);
    const otpResponses=await Promise.all([post(prefix+'/otp/verify',winner.auth,{otp:second}),post(prefix+'/otp/verify',winner.auth,{otp:second})]);
    expect(otpResponses.map(x=>x.status).sort()).toEqual([200,409]);
    expect((await prisma.order.findUniqueOrThrow({where:{id:order.id}})).status).toBe('DELIVERED');
    expect((await prisma.driver.findUniqueOrThrow({where:{id:winnerId}})).availability).toBe('BUSY');
    await post(prefix+'/complete',winner.auth,{receivedAmount:1,currencyUnit:'NEW_LIRA'}).expect(400);
    await prisma.cashCollection.update({where:{deliveryId:id},data:{currency:'USD'}});
    await post(prefix+'/complete',winner.auth,{receivedAmount:75,currencyUnit:'NEW_LIRA'}).expect(409);
    expect((await prisma.order.findUniqueOrThrow({where:{id:order.id}})).status).toBe('DELIVERED');
    await prisma.cashCollection.update({where:{deliveryId:id},data:{currency:'SYP'}});
    await post(prefix+'/complete',winner.auth,{receivedAmount:75}).expect(400);
    await prisma.cashCollection.update({where:{deliveryId:id},data:{currencyUnit:'UNVERIFIED'}});
    await post(prefix+'/complete',winner.auth,{receivedAmount:75,currencyUnit:'NEW_LIRA'}).expect(409);
    await prisma.cashCollection.update({where:{deliveryId:id},data:{currencyUnit:'NEW_LIRA'}});
    await post(prefix+'/complete',winner.auth,{receivedAmount:75,currencyUnit:'NEW_LIRA'}).expect(200);
    expect((await prisma.order.findUniqueOrThrow({where:{id:order.id}})).status).toBe('COMPLETED');
    expect((await prisma.driver.findUniqueOrThrow({where:{id:winnerId}})).availability).toBe('AVAILABLE');
    expect((await get('/driver/history',winner.auth).expect(200)).body.data.some((x:any)=>x.id===id)).toBe(true);
    expect((await get('/driver/history',loser.auth).expect(200)).body.data.some((x:any)=>x.id===id)).toBe(false);
    expect(await prisma.deliveryStateHistory.count({where:{deliveryId:id,newState:'COMPLETED'}})).toBe(1);
    const notices=await prisma.notification.findMany({where:{userId:customer.user.id,type:'ORDER_STATUS'}});
    expect(notices).toHaveLength(3);
    expect(notices.map(row=>row.body).sort()).toEqual(['طلبك قيد التوصيل','تم التسليم','اكتمل الطلب'].sort());
    expect(JSON.stringify(notices)).not.toContain('Synthetic destination');
    expect((await get(tracking,customer.auth).expect(200)).body.data.delivery.currentLocations).toEqual([]);
  });
  it('locks exhausted/expired OTPs and preserves BUSY plus unresolved cash exceptions', async () => {
    const customer=await actor('CUSTOMER'), driverUser=await actor('DRIVER');
    const driver=await prisma.driver.create({data:{userId:driverUser.user.id,approvalStatus:'APPROVED',availability:'BUSY'}});
    const pharmacy=await prisma.pharmacy.create({data:{name:'Synthetic OTP test',address:'Synthetic pickup',latitude:35.5,longitude:35.7,approvalStatus:'APPROVED',operationalStatus:'OPEN'}});
    const order=await prisma.order.create({data:{customerId:customer.user.id,pharmacyId:pharmacy.id,status:'IN_DELIVERY',
      deliveryAddress:'Synthetic destination',deliveryLatitude:35.51,deliveryLongitude:35.71,medicineSubtotal:125,deliveryFee:75,totalAmount:200,currencyUnit:'NEW_LIRA',pricingCurrencyUnit:'NEW_LIRA',
      payments:{create:{status:'PAID',paidAt:new Date(),idempotencyKey:'synthetic-delivery-exception',provider:'SYNTHETIC_ISOLATED_TEST',amount:200,currency:'SYP',currencyUnit:'NEW_LIRA'}}}});
    const delivery=await prisma.delivery.create({data:{orderId:order.id,driverId:driver.id,status:'OTP_PENDING',pickupAddress:'Synthetic pickup',pickupLatitude:35.5,pickupLongitude:35.7,
      dropoffAddress:'Synthetic destination',dropoffLatitude:35.51,dropoffLongitude:35.71}});
    const post=(path:string,auth:string,body:object={})=>request(app.getHttpServer()).post(api(path)).set('Authorization',auth).send(body);
    const issue='/customer-delivery/deliveries/'+delivery.id+'/otp';
    const prefix='/driver/deliveries/'+delivery.id;
    const first=(await post(issue,customer.auth).expect(200)).body.data.otp;
    const wrong=first==='000000'?'000001':'000000';
    for(let i=0;i<3;i++) await post(prefix+'/otp/verify',driverUser.auth,{otp:wrong}).expect(400);
    await post(prefix+'/otp/verify',driverUser.auth,{otp:first}).expect(400);
    expect((await prisma.deliveryOtp.findFirstOrThrow({where:{deliveryId:delivery.id}})).status).toBe('LOCKED');
    const second=(await post(issue,customer.auth).expect(200)).body.data.otp;
    // Force only this synthetic OTP's expiry to test the boundary without a wall-clock delay.
    await prisma.deliveryOtp.updateMany({where:{deliveryId:delivery.id,status:'ACTIVE'},data:{expiresAt:new Date(0)}});
    await post(prefix+'/otp/verify',driverUser.auth,{otp:second}).expect(400);
    expect(await prisma.deliveryOtp.count({where:{deliveryId:delivery.id,status:'EXPIRED'}})).toBe(1);
    const third=(await post(issue,customer.auth).expect(200)).body.data.otp;
    await post(issue,customer.auth).expect(429);
    await post(prefix+'/otp/verify',driverUser.auth,{otp:third}).expect(200);
    await post(prefix+'/cash-exception',driverUser.auth,{receivedAmount:25,currencyUnit:'NEW_LIRA'}).expect(200);
    expect((await prisma.delivery.findUniqueOrThrow({where:{id:delivery.id}})).status).toBe('EXCEPTION');
    expect((await prisma.cashCollection.findUniqueOrThrow({where:{deliveryId:delivery.id}})).status).toBe('PARTIALLY_PAID');
    expect((await prisma.order.findUniqueOrThrow({where:{id:order.id}})).status).toBe('DELIVERED');
    expect((await prisma.driver.findUniqueOrThrow({where:{id:driver.id}})).availability).toBe('BUSY');
    await post(prefix+'/complete',driverUser.auth,{receivedAmount:75,currencyUnit:'NEW_LIRA'}).expect(409);
  });

});
