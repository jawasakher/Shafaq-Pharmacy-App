import { randomBytes, randomInt } from 'node:crypto';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AuthSessionService } from '../src/identity/auth-session.service.js';
import { OTP_DELIVERY } from '../src/identity/otp-delivery.port.js';
import { TestOtpDeliveryService } from '../src/identity/test-otp-delivery.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createFixtureInternalToken } from './fixtures/admin-session.js';

describe('Address API ownership and coordinates',()=>{
  let app:INestApplication;
  let prisma:PrismaService;
  let sessions:AuthSessionService;
  const ids=new Set<string>();
  const path='/api/v1/addresses';
  const address={type:'HOME',label:'Synthetic label',address:'Synthetic street 1',latitude:35.5141,longitude:35.7767,isDefault:true};
  beforeAll(async()=>{
    process.env.SHAFAQ_OTP_HASH_SECRET=randomBytes(32).toString('hex');
    const module=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(OTP_DELIVERY).useClass(TestOtpDeliveryService).compile();
    app=module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true}));
    await app.init();
    prisma=app.get(PrismaService);sessions=app.get(AuthSessionService);
  });
  afterAll(async()=>{
    if(prisma&&ids.size)await prisma.user.deleteMany({where:{id:{in:[...ids]}}});
    await app?.close();
  });
  async function user(role:'CUSTOMER'|'OWNER'='CUSTOMER'){
    const created=await prisma.user.create({data:{phone:`+963991${randomInt(100000000,999999999)}`,role}});
    ids.add(created.id);
    const token=role==='CUSTOMER'?(await sessions.createCustomerSession(created.id)).token:await createFixtureInternalToken(app,created.id);
    return {id:created.id,token};
  }
  const auth=(token:string)=>`Bearer ${token}`;
  it('creates, lists, patches and deletes addresses only for the authenticated owner',async()=>{
    const [a,b,owner]=await Promise.all([user(),user(),user('OWNER')]);
    await request(app.getHttpServer()).get(path).expect(401);
    const created=await request(app.getHttpServer()).post(path).set('Authorization',auth(a.token)).send(address).expect(201);
    const id=created.body.data.id as string;
    expect(created.body.data).toMatchObject({...address,userId:a.id});
    const own=await request(app.getHttpServer()).get(path).set('Authorization',auth(a.token)).expect(200);
    expect(own.body.data.items).toHaveLength(1);
    const foreign=await request(app.getHttpServer()).get(path).set('Authorization',auth(b.token)).expect(200);
    expect(foreign.body.data.items).toEqual([]);
    await request(app.getHttpServer()).patch(`${path}/${id}`).set('Authorization',auth(b.token)).send(address).expect(404);
    await request(app.getHttpServer()).delete(`${path}/${id}`).set('Authorization',auth(owner.token)).expect(404);
    const updated=await request(app.getHttpServer()).patch(`${path}/${id}`).set('Authorization',auth(a.token)).send({...address,address:'New synthetic address',latitude:0,longitude:0}).expect(200);
    expect(updated.body.data).toMatchObject({address:'New synthetic address',latitude:0,longitude:0});
    await request(app.getHttpServer()).delete(`${path}/${id}`).set('Authorization',auth(a.token)).expect(204);
    await request(app.getHttpServer()).delete(`${path}/${id}`).set('Authorization',auth(a.token)).expect(404);
    expect(await prisma.address.count({where:{userId:a.id}})).toBe(0);
    // Permission matrix allows other authenticated roles to manage their own addresses only.
    await request(app.getHttpServer()).post(path).set('Authorization',auth(owner.token)).send(address).expect(201);
  });
  it('rejects invalid coordinates, fields, and userId impersonation without writes',async()=>{
    const a=await user(),b=await user();
    for(const input of [
      {...address,latitude:90.0000001},{...address,longitude:-180.0000001},{...address,latitude:'35'},
      {...address,type:'UNKNOWN'},{...address,address:'  '},{...address,address:'x'.repeat(501)},
      {...address,label:'x'.repeat(101)},{...address,isDefault:'true'},{...address,userId:b.id},
      {...address,longitude:null},
    ]) await request(app.getHttpServer()).post(path).set('Authorization',auth(a.token)).send(input).expect(400);
    expect(await prisma.address.count({where:{userId:a.id}})).toBe(0);
  });
  it('serializes competing default addresses and does not erase another customer default',async()=>{
    const [a,b]=await Promise.all([user(),user()]);
    await request(app.getHttpServer()).post(path).set('Authorization',auth(b.token)).send(address).expect(201);
    const created=await Promise.all([1,2,3].map(n=>request(app.getHttpServer()).post(path)
      .set('Authorization',auth(a.token)).send({...address,address:`Synthetic ${n}`}).expect(201)));
    expect(await prisma.address.count({where:{userId:a.id,isDefault:true}})).toBe(1);
    expect(await prisma.address.count({where:{userId:b.id,isDefault:true}})).toBe(1);
    await Promise.all(created.map(row=>request(app.getHttpServer()).patch(`${path}/${row.body.data.id}`)
      .set('Authorization',auth(a.token)).send({...address,address:'Default candidate'}).expect(200)));
    expect(await prisma.address.count({where:{userId:a.id,isDefault:true}})).toBe(1);
    expect(await prisma.address.count({where:{userId:b.id,isDefault:true}})).toBe(1);
  });
});
