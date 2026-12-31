import { config } from 'dotenv';

if (process.env.NODE_ENV !== 'test') config();

import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

async function bootstrap() {
  const { AppModule } = await import('./app.module.js');
  const rawPort = process.env.PORT;
  const port = rawPort ? parseInt(rawPort, 10) : 3000;

  console.log(`BOOTSTRAP: Initializing Shafaq API server on port ${port}...`);

  const app = await NestFactory.create(AppModule, { rawBody: true });

  app.enableCors();

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  await app.listen(port, '0.0.0.0');
  console.log(`BOOTSTRAP: Shafaq API is successfully listening on http://0.0.0.0:${port}`);
}

bootstrap().catch(() => {
  console.error('FATAL BOOTSTRAP ERROR: Shafaq API failed to start safely');
  process.exit(1);
});
