import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma/prisma.service.js';
import { PrivateDiskStorageService } from './prescription/storage/private-disk-storage.service.js';

// Readiness is an infrastructure/configuration check, not release approval.
// Never reveal raw environment values or test an external provider here.
export function productionConfigPresent(env: NodeJS.ProcessEnv) {
  const otp = (env.SHAFAQ_OTP_HASH_SECRET?.trim().length ?? 0) >= 32;
  const storageSigning = (env.SHAFAQ_STORAGE_SIGNING_SECRET?.trim().length ?? 0) >= 16;
  const mail = Boolean((env.SMTP_USER || env.GMAIL_USER) && (env.SMTP_PASS || env.GMAIL_PASS)) ||
    ['EMAILJS_SERVICE_ID','EMAILJS_TEMPLATE_ID','EMAILJS_PUBLIC_KEY','EMAILJS_PRIVATE_KEY'].every(key => Boolean(env[key]?.trim()));
  const pricing = ['SHAFAQ_PRICING_BASE_FEE','SHAFAQ_PRICING_PER_KM'].every(key => {
    const raw=env[key]?.trim();if(!raw)return false;
    try {const value=new Prisma.Decimal(raw);return value.isFinite()&&!value.isNegative()&&!value.greaterThan('9999999999.99');}catch{return false;}
  });
  const maxDistance = env.SHAFAQ_PRICING_MAX_DISTANCE_KM?.trim();
  return otp && storageSigning && mail && pricing && (!maxDistance || (Number.isFinite(Number(maxDistance)) && Number(maxDistance)>=0));
}

@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService, private readonly storage: PrivateDiskStorageService) {}

  @Get()
  getHello(): string { return 'Shafaq Healthcare API Service is running successfully 🚀'; }
  @Get('health/live')
  liveness() { return {status:'ok'}; }
  @Get('health')
  async healthCheck() {
    const production = process.env.NODE_ENV === 'production';
    if (production && !productionConfigPresent(process.env)) throw new ServiceUnavailableException({status:'unavailable',reason:'configuration'});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const database=this.prisma.$queryRaw`SELECT 1`.catch(()=>{throw new Error('database');});
      const storage=production ? this.storage.assertReady().catch(()=>{throw new Error('storage');}) : Promise.resolve();
      await Promise.race([Promise.all([database,storage]),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),3000);})]);
      return {status:'ok',timestamp:new Date().toISOString()};
    } catch (reason) {
      throw new ServiceUnavailableException({status:'unavailable',reason:reason instanceof Error && ['storage','timeout'].includes(reason.message) ? reason.message : 'database'});
    } finally {if(timer)clearTimeout(timer);}
  }
}
