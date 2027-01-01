import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { AdminVerificationController,VerificationController } from './verification.controller.js';
import { VerificationService } from './verification.service.js';
@Module({imports:[PrismaModule,IdentityModule],controllers:[VerificationController,AdminVerificationController],providers:[VerificationService]})
export class VerificationModule {}
