import { Controller, Get, Post, HttpCode, HttpStatus, Param, Req, UseGuards, Header } from '@nestjs/common';
import type { Request } from 'express';
import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { CustomerIdentityGuard } from '../identity/customer-identity.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { DeliveryService } from './delivery.service.js';

type AuthReq = Request & { user: { id: string } };

@Controller('api/v1/pharmacy-delivery')
@UseGuards(InternalIdentityGuard, RolesGuard)
@Roles('OWNER', 'PHARMACIST')
export class PharmacyDeliveryController {
  constructor(private readonly deliveries: DeliveryService) {}

  @Get('orders/:id')
  async status(@Req() req: AuthReq, @Param('id') id: string) {
    return { success: true, data: await this.deliveries.pharmacyStatus(req.user.id, id) };
  }

  @Post('orders/:id/dispatch')
  @HttpCode(HttpStatus.OK)
  async dispatch(@Req() req: AuthReq, @Param('id') id: string) {
    return { success: true, data: await this.deliveries.dispatch(req.user.id, id) };
  }

  @Post('orders/:id/handover')
  @HttpCode(HttpStatus.OK)
  async handover(@Req() req: AuthReq, @Param('id') id: string) {
    return { success: true, data: await this.deliveries.pharmacyHandover(req.user.id, id) };
  }
}

@Controller('api/v1/customer-delivery')
@UseGuards(CustomerIdentityGuard, RolesGuard)
@Roles('CUSTOMER')
export class CustomerDeliveryController {
  constructor(private readonly deliveries: DeliveryService) {}

  @Get('orders/:id')
  async tracking(@Req() req: AuthReq, @Param('id') id: string) {
    return { success: true, data: await this.deliveries.customerTracking(req.user.id, id) };
  }

  @Post('deliveries/:id/otp')
  @Header("Cache-Control", "no-store")
  @HttpCode(HttpStatus.OK)
  async otp(@Req() req: AuthReq, @Param('id') id: string) {
    return { success: true, data: await this.deliveries.issueOtp(req.user.id, id) };
  }
}
