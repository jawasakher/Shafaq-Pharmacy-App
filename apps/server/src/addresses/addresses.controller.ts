import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { IdentityGuard } from '../identity/identity.guard.js';
import { AddressDto } from './address.dto.js';
import { AddressesService } from './addresses.service.js';

type AuthenticatedRequest = Request & { user: { id: string } };

@Controller('api/v1/addresses')
@UseGuards(IdentityGuard)
export class AddressesController {
  constructor(private readonly addresses: AddressesService) {}

  @Get()
  async list(@Req() request: AuthenticatedRequest) {
    return { success: true, requestId: randomUUID(), data: await this.addresses.list(request.user.id) };
  }

  @Post()
  async create(@Req() request: AuthenticatedRequest, @Body() input: AddressDto) {
    return { success: true, requestId: randomUUID(), data: await this.addresses.create(request.user.id, input) };
  }

  @Patch(':addressId')
  async update(@Req() request: AuthenticatedRequest, @Param('addressId') addressId: string, @Body() input: AddressDto) {
    return { success: true, requestId: randomUUID(), data: await this.addresses.update(request.user.id,addressId,input) };
  }

  @Delete(':addressId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@Req() request: AuthenticatedRequest, @Param('addressId') addressId: string) {
    await this.addresses.delete(request.user.id,addressId);
  }
}
