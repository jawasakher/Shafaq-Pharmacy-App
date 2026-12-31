import { randomInt, randomUUID } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

describe('notification consent and withdrawal (isolated HTTP)', () => {
  let app: INestApplication, prisma: PrismaService, sessions: AuthSessionService;
  const userIds = new Set<string>();
  const pref = '/api/v1/devices/notification-preference';
  const device = '/api/v1/devices/push-token';
  beforeAll(async () => {
    const mod = await Test.createTestingModule({imports:[AppModule]}).overrideProvider(OTP_DELIVERY).useClass(TestOtpDeliveryService).compile();
    app = mod.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));
    await app.init(); prisma=app.get(PrismaService);sessions=app.get(AuthSessionService);
  });
  afterEach(async () => {
    await prisma.auditLog.deleteMany({where:{actorId:{in:[...userIds]},action:'NOTIFICATION_CONSENT_CHANGED'}});
    await prisma.user.deleteMany({where:{id:{in:[...userIds]}}});userIds.clear();
  });
  afterAll(async ()=>{await app?.close();});
  async function user() {
    const id=randomUUID();userIds.add(id);await prisma.user.create({data:{id,phone:`+963${randomInt(900000000,1000000000)}`,role:'CUSTOMER',name:'Synthetic notification account'}});
    return {id,token:(await sessions.createCustomerSession(id)).token};
  }
  const get=(token:string)=>request(app.getHttpServer()).get(pref).set('Authorization',`Bearer ${token}`);
  const patch=(token:string,enabled:unknown)=>request(app.getHttpServer()).patch(pref).set('Authorization',`Bearer ${token}`).send({enabled});
  const register=(token:string,pushToken:string,platform='android')=>request(app.getHttpServer()).post(device).set('Authorization',`Bearer ${token}`).send({token:pushToken,platform});
  it('requires explicit consent, cannot steal another account subscription, withdraws only caller tokens',async()=>{
    const a=await user(),b=await user(),ta=`ExponentPushToken[${randomUUID()}]`,tb=`ExponentPushToken[${randomUUID()}]`;
    await request(app.getHttpServer()).patch(pref).send({enabled:true}).expect(401);
    expect((await get(a.token).expect(200)).body.data).toEqual({enabled:false});
    await patch(a.token,'true').expect(400);
    await register(a.token,ta).expect(403);
    await prisma.deviceToken.create({data:{userId:a.id,token:ta,platform:'android'}});
    await patch(a.token,true).expect(200);await patch(b.token,true).expect(200);
    expect(await prisma.deviceToken.count({where:{userId:a.id,consentGrantedAt:{not:null}}})).toBe(0);
    await register(a.token,'invalid').expect(400);await register(a.token,ta,'web').expect(400);
    await register(a.token,ta).expect(200);await register(b.token,tb).expect(200);
    expect(await prisma.deviceToken.count({where:{userId:a.id,consentGrantedAt:{not:null}}})).toBe(1);
    await register(b.token,ta).expect(409);
    await patch(a.token,false).expect(200);
    expect((await get(a.token).expect(200)).body.data).toEqual({enabled:false});
    expect((await get(b.token).expect(200)).body.data).toEqual({enabled:true});
    expect(await prisma.deviceToken.count({where:{userId:a.id}})).toBe(0);
    expect(await prisma.deviceToken.count({where:{userId:b.id,token:tb}})).toBe(1);
    await register(a.token,ta).expect(403);
    expect(await prisma.auditLog.count({where:{actorId:a.id,action:'NOTIFICATION_CONSENT_CHANGED'}})).toBe(2);
  });
  it('lists only caller notifications; cursor and read operations enforce ownership',async()=>{
    const a=await user(),b=await user();
    const one=await prisma.notification.create({data:{userId:a.id,type:'ORDER_STATUS',title:'Synthetic update 1',body:'Generic'}});
    const two=await prisma.notification.create({data:{userId:a.id,type:'ORDER_STATUS',title:'Synthetic update 2',body:'Generic'}});
    const other=await prisma.notification.create({data:{userId:b.id,type:'ORDER_STATUS',title:'Synthetic other',body:'Private'}});
    const list=()=>request(app.getHttpServer()).get('/api/v1/notifications').set('Authorization',`Bearer ${a.token}`);
    const read=(id:string)=>request(app.getHttpServer()).patch(`/api/v1/notifications/${id}/read`).set('Authorization',`Bearer ${a.token}`);
    const first=(await list().query({limit:1}).expect(200)).body.data;
    const second=(await list().query({limit:1,cursor:first.nextCursor}).expect(200)).body.data;
    expect(new Set([first.items[0].id,second.items[0].id])).toEqual(new Set([one.id,two.id]));
    expect(second.nextCursor).toBeNull();
    await list().query({cursor:other.id}).expect(404);await read(other.id).expect(404);
    const readAt=(await read(one.id).expect(200)).body.data.readAt;
    expect((await read(one.id).expect(200)).body.data.readAt).toBe(readAt);
    expect((await prisma.notification.findUniqueOrThrow({where:{id:other.id}})).isRead).toBe(false);
  });
  it('withdrawal and registration races cannot leave an opted-out account subscribed',async()=>{
    const a=await user();await patch(a.token,true).expect(200);
    const results=await Promise.all([register(a.token,`ExponentPushToken[${randomUUID()}]`),patch(a.token,false),register(a.token,`ExpoPushToken[${randomUUID()}]`)]);
    expect(results[1].status).toBe(200);
    expect([200,403]).toContain(results[0].status);expect([200,403]).toContain(results[2].status);
    expect((await get(a.token).expect(200)).body.data.enabled).toBe(false);
    expect(await prisma.deviceToken.count({where:{userId:a.id}})).toBe(0);
  });
});
