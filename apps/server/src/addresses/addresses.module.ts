import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { AddressesController } from './addresses.controller.js';
import { AddressesService } from './addresses.service.js';
@Module({ imports: [IdentityModule, PrismaModule], controllers: [AddressesController], providers: [AddressesService] })
export class AddressesModule {}
