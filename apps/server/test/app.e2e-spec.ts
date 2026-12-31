import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('identity route is mounted', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/me')
      .expect(401);
  });

  it('serves the Shafaq root and health endpoint', async () => {
    await request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Shafaq Healthcare API Service is running successfully 🚀');
    const health = await request(app.getHttpServer()).get('/health').expect(200);
    expect(health.body.status).toBe('ok');
    expect(Number.isFinite(Date.parse(health.body.timestamp))).toBe(true);
  });

  afterEach(async () => {
    await app.close();
  });
});
