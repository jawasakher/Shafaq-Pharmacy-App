import { Test, TestingModule } from '@nestjs/testing';
import { AppController, productionConfigPresent } from './app.controller.js';
import { PrismaService } from './prisma/prisma.service.js';
import { PrivateDiskStorageService } from './prescription/storage/private-disk-storage.service.js';

describe('AppController', () => {
  let appController: AppController;
  let module: TestingModule;
  let query: ReturnType<typeof vi.fn>;
  let storage: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    query = vi.fn().mockResolvedValue([{ '?column?': 1 }]);
    storage = vi.fn().mockResolvedValue(undefined);
    module = await Test.createTestingModule({
      controllers: [AppController],
      providers: [{ provide: PrismaService, useValue: { $queryRaw: query } },{provide:PrivateDiskStorageService,useValue:{assertReady:storage}}],
    }).compile();
    appController = module.get(AppController);
  });
  afterEach(async () => { vi.unstubAllEnvs(); await module.close(); });

  it('returns the greeting', () => {
    expect(appController.getHello()).toContain('Shafaq Healthcare API Service is running successfully');
  });
  it('reports readiness only after a real database query', async () => {
    expect(await appController.healthCheck()).toMatchObject({ status: 'ok' });
    expect(query).toHaveBeenCalledOnce();
  });
  it('returns service unavailable on database outage while liveness stays up', async () => {
    query.mockRejectedValue(new Error('test database unavailable'));
    await expect(appController.healthCheck()).rejects.toMatchObject({ status: 503 });
    expect(appController.liveness()).toEqual({ status: 'ok' });
  });
  it('production readiness fails closed on missing configuration and a lost storage volume', async () => {
    const synthetic: NodeJS.ProcessEnv = { NODE_ENV:'production', SHAFAQ_OTP_HASH_SECRET:'synthetic-otp-key-32-characters-long',SHAFAQ_STORAGE_SIGNING_SECRET:'synthetic-storage-key-only',SMTP_USER:'noreply@example.invalid',SMTP_PASS:'synthetic-test-only',SHAFAQ_PRICING_BASE_FEE:'100',SHAFAQ_PRICING_PER_KM:'10' };
    expect(productionConfigPresent({})).toBe(false);
    expect(productionConfigPresent(synthetic)).toBe(true);
    expect(productionConfigPresent({...synthetic,SHAFAQ_PRICING_BASE_FEE:'-1'})).toBe(false);
    for (const [k,v] of Object.entries(synthetic)) vi.stubEnv(k,v);
    vi.stubEnv('SHAFAQ_OTP_HASH_SECRET','');
    await expect(appController.healthCheck()).rejects.toMatchObject({status:503,response:{reason:'configuration'}});
    vi.stubEnv('SHAFAQ_OTP_HASH_SECRET',synthetic.SHAFAQ_OTP_HASH_SECRET!);
    storage.mockRejectedValue(new Error('synthetic private mount lost'));
    await expect(appController.healthCheck()).rejects.toMatchObject({status:503,response:{reason:'storage'}});
    expect(appController.liveness()).toEqual({status:'ok'});
  });
});
