import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service.js';

@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  getHello(): string {
    return 'Shafaq Healthcare API Service is running successfully 🚀';
  }

  @Get('health/live')
  liveness() { return { status: 'ok' }; }

  @Get('health')
  async healthCheck() {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.prisma.$queryRaw`SELECT 1`,
        new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Readiness timeout')), 3000); }),
      ]);
      return { status: 'ok', timestamp: new Date().toISOString() };
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable', reason: 'database' });
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}
