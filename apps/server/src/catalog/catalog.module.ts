import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { CatalogController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';
@Module({imports:[IdentityModule,PrismaModule],controllers:[CatalogController],providers:[CatalogService]})
export class CatalogModule {}
