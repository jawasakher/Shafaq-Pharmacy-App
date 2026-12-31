import { config } from 'dotenv';

if (process.env.NODE_ENV !== 'test') config();

import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { readRuntimeConfig } from './runtime-config.js';
import type { Request, Response, NextFunction } from 'express';

async function bootstrap() {
  const { AppModule } = await import('./app.module.js');
  const { mode, port, proxyList, originAllowed } = readRuntimeConfig(process.env);

  console.log(`BOOTSTRAP: Initializing Shafaq API server on port ${port}...`);

  const app = await NestFactory.create(AppModule, { rawBody: true });

  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.set('trust proxy', proxyList.length ? proxyList : false);
  app.enableCors({
    origin: (origin: string | undefined, callback: (error: Error | null, allow?: boolean) => void) => callback(null, originAllowed(origin)),
    credentials: false,
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Device-Id'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const host = mode === 'test' ? '127.0.0.1' : '0.0.0.0';
  await app.listen(port, host);
  console.log(`BOOTSTRAP: Shafaq API is successfully listening on port ${port}`);
}

bootstrap().catch(() => {
  console.error('FATAL BOOTSTRAP ERROR: Shafaq API failed to start safely');
  process.exit(1);
});
