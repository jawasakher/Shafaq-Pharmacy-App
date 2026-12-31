import { Module } from '@nestjs/common';

import { IdentityModule } from '../identity/identity.module.js';
import { PharmacyModule } from '../pharmacy/pharmacy.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';

@Module({
  imports: [PrismaModule, IdentityModule, PharmacyModule],
  controllers: [AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}
