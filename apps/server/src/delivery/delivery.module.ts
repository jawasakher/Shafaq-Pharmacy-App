import { Module } from '@nestjs/common';

import { IdentityModule } from '../identity/identity.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { DeliveryService } from './delivery.service.js';
import { CustomerDeliveryController, PharmacyDeliveryController } from './participant-delivery.controller.js';
import { DriverController } from './driver.controller.js';

@Module({
  imports: [PrismaModule, IdentityModule],
  controllers: [DriverController, CustomerDeliveryController, PharmacyDeliveryController],
  providers: [DeliveryService],
  exports: [DeliveryService],
})
export class DeliveryModule {}
