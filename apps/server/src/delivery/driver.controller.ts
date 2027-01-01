import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';

import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { DeliveryService } from './delivery.service.js';
import { UpdateLocationDto } from './dto/update-location.dto.js';

type AuthenticatedRequest = Request & {
  user: {
    id: string;
    role: string;
  };
};

@Controller('api/v1/driver')
@UseGuards(InternalIdentityGuard, RolesGuard)
@Roles('DRIVER')
export class DriverController {
  constructor(private readonly deliveryService: DeliveryService) {}

  @Get('me')
  async profile(@Req() req: AuthenticatedRequest) {
    return { success: true, data: await this.deliveryService.getProfile(req.user.id) };
  }

  @Get('active')
  async active(@Req() req: AuthenticatedRequest) {
    return { success: true, data: await this.deliveryService.activeDelivery(req.user.id) };
  }

  @Get('history')
  async history(@Req() req: AuthenticatedRequest) {
    return { success: true, data: await this.deliveryService.history(req.user.id) };
  }

  @Post('deliveries/:id/status')
  @HttpCode(HttpStatus.OK)
  async advance(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: { status?: unknown }) {
    return { success: true, data: await this.deliveryService.advance(req.user.id, id, body?.status) };
  }

  @Post('deliveries/:id/otp/verify')
  @HttpCode(HttpStatus.OK)
  async verifyOtp(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: { otp?: unknown }) {
    return { success: true, data: await this.deliveryService.verifyOtp(req.user.id, id, body?.otp) };
  }

  @Post('location')
  @HttpCode(HttpStatus.OK)
  async updateLocation(
    @Req() request: AuthenticatedRequest,
    @Body() dto: UpdateLocationDto,
  ) {
    return {
      success: true,
      data: await this.deliveryService.updateDriverLocation(
        request.user.id,
        dto,
      ),
    };
  }

  @Post('availability')
  @HttpCode(HttpStatus.OK)
  async toggleAvailability(
    @Req() request: AuthenticatedRequest,
    @Body() body: { availability: 'OFFLINE' | 'AVAILABLE' | 'BUSY' },
  ) {
    return {
      success: true,
      data: await this.deliveryService.toggleAvailability(
        request.user.id,
        body?.availability,
      ),
    };
  }

  @Get('offers')
  async listOffers(@Req() request: AuthenticatedRequest) {
    return {
      success: true,
      data: await this.deliveryService.listDeliveryOffers(request.user.id),
    };
  }

  @Post('offers/:id/accept')
  @HttpCode(HttpStatus.OK)
  async acceptOffer(
    @Req() request: AuthenticatedRequest,
    @Param('id') offerId: string,
  ) {
    return {
      success: true,
      data: await this.deliveryService.acceptDeliveryOffer(
        request.user.id,
        offerId,
      ),
    };
  }

  @Post('deliveries/:id/pickup')
  @HttpCode(HttpStatus.OK)
  async pickupDelivery(
    @Req() request: AuthenticatedRequest,
    @Param('id') deliveryId: string,
  ) {
    return {
      success: true,
      data: await this.deliveryService.pickupDelivery(
        request.user.id,
        deliveryId,
      ),
    };
  }

  @Post('deliveries/:id/exception')
  @HttpCode(HttpStatus.OK)
  async reportException(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: {reason?:unknown}) {
    return {success:true,data:await this.deliveryService.reportException(req.user.id,id,body?.reason)};
  }

  @Post('deliveries/:id/cash-exception')
  @HttpCode(HttpStatus.OK)
  async reportCashException(@Req() req: AuthenticatedRequest,@Param('id') id:string,@Body() body:{receivedAmount?:unknown;currencyUnit?:unknown}) {
    return {success:true,data:await this.deliveryService.reportCashException(req.user.id,id,body?.receivedAmount,body?.currencyUnit)};
  }

  @Post('deliveries/:id/complete')
  @HttpCode(HttpStatus.OK)
  async completeDelivery(
    @Req() request: AuthenticatedRequest,
    @Param('id') deliveryId: string,
    @Body() body: { receivedAmount?: unknown; currencyUnit?: unknown },
  ) {
    return {
      success: true,
      data: await this.deliveryService.completeDelivery(
        request.user.id,
        deliveryId,
        body?.receivedAmount,
        body?.currencyUnit,
      ),
    };
  }
}
