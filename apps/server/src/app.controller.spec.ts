import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { PrismaService } from './prisma/prisma.service.js';

describe('AppController', () => {
  let appController: AppController;
  let module: TestingModule;
  let query: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    query = vi.fn().mockResolvedValue([{ '?column?': 1 }]);
    module = await Test.createTestingModule({
      controllers: [AppController],
      providers: [{ provide: PrismaService, useValue: { $queryRaw: query } }],
    }).compile();
    appController = module.get(AppController);
  });
  afterEach(async () => { await module.close(); });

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
});
