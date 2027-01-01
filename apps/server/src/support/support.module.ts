import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AdminSupportController,SupportController } from './support.controller.js';
import { SupportService } from './support.service.js';
@Module({imports:[IdentityModule,PrismaModule],controllers:[SupportController,AdminSupportController],providers:[SupportService]})
export class SupportModule {}
