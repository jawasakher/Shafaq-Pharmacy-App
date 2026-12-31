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

import { CustomerIdentityGuard } from '../identity/customer-identity.guard.js';
import { IdentityGuard } from '../identity/identity.guard.js';
import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { ConsultationService } from './consultation.service.js';
import { AssignConsultationDto } from './dto/assign-consultation.dto.js';
import { CreateConsultationDto } from './dto/create-consultation.dto.js';
import { SendMessageDto } from './dto/send-message.dto.js';

type AuthenticatedRequest = Request & {
  user: {
    id: string;
    role: string;
  };
};

@Controller('api/v1')
export class ConsultationController {
  constructor(private readonly consultationService: ConsultationService) {}

  @Post('consultations')
  @UseGuards(CustomerIdentityGuard, RolesGuard)
  @Roles('CUSTOMER')
  async createConsultation(
    @Req() request: AuthenticatedRequest,
    @Body() dto: CreateConsultationDto,
  ) {
    return {
      success: true,
      data: await this.consultationService.createConsultation(
        request.user.id,
        dto,
      ),
    };
  }

  @Get('consultations')
  @UseGuards(CustomerIdentityGuard, RolesGuard)
  @Roles('CUSTOMER')
  async listCustomerConsultations(@Req() request: AuthenticatedRequest) {
    return {
      success: true,
      data: await this.consultationService.listCustomerConsultations(
        request.user.id,
      ),
    };
  }

  @Get('pharmacy/consultations')
  @UseGuards(InternalIdentityGuard, RolesGuard)
  @Roles('OWNER', 'PHARMACIST')
  async listPendingConsultations(@Req() request: AuthenticatedRequest) {
    return {
      success: true,
      data: await this.consultationService.listPendingConsultationsForPharmacist(
        request.user.id,
        request.user.role,
      ),
    };
  }

  @Post('consultations/:id/assign')
  @HttpCode(HttpStatus.OK)
  @UseGuards(InternalIdentityGuard, RolesGuard)
  @Roles('OWNER', 'PHARMACIST')
  async assignConsultation(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: AssignConsultationDto,
  ) {
    return {
      success: true,
      data: await this.consultationService.assignConsultation(
        request.user.id,
        request.user.role,
        id,
        dto?.pharmacistId,
      ),
    };
  }

  @Get('pharmacy/consultations/:id/eligible-pharmacists')
  @UseGuards(InternalIdentityGuard, RolesGuard)
  @Roles('OWNER')
  async eligiblePharmacists(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return {
      success: true,
      data: await this.consultationService.listEligiblePharmacists(
        request.user.id,
        id,
      ),
    };
  }

  @Get('consultations/:id')
  @UseGuards(IdentityGuard)
  async getConsultation(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return {
      success: true,
      data: await this.consultationService.getConsultation(
        request.user.id,
        request.user.role,
        id,
      ),
    };
  }

  @Post('consultations/:id/start')
  @HttpCode(HttpStatus.OK)
  @UseGuards(InternalIdentityGuard, RolesGuard)
  @Roles('PHARMACIST')
  async startConsultation(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return {
      success: true,
      data: await this.consultationService.transition(
        request.user.id,
        request.user.role,
        id,
        'start',
      ),
    };
  }

  @Post('consultations/:id/wait-for-customer')
  @HttpCode(HttpStatus.OK)
  @UseGuards(InternalIdentityGuard, RolesGuard)
  @Roles('PHARMACIST')
  async waitForCustomer(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return {
      success: true,
      data: await this.consultationService.transition(
        request.user.id,
        request.user.role,
        id,
        'wait',
      ),
    };
  }

  @Post('consultations/:id/complete')
  @HttpCode(HttpStatus.OK)
  @UseGuards(InternalIdentityGuard, RolesGuard)
  @Roles('PHARMACIST')
  async completeConsultation(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return {
      success: true,
      data: await this.consultationService.transition(
        request.user.id,
        request.user.role,
        id,
        'complete',
      ),
    };
  }

  @Post('consultations/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CustomerIdentityGuard, RolesGuard)
  @Roles('CUSTOMER')
  async cancelConsultation(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return {
      success: true,
      data: await this.consultationService.transition(
        request.user.id,
        request.user.role,
        id,
        'cancel',
      ),
    };
  }

  @Get('consultations/:id/messages')
  @UseGuards(IdentityGuard)
  async listMessages(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    return {
      success: true,
      data: await this.consultationService.listMessages(
        request.user.id,
        request.user.role,
        id,
      ),
    };
  }

  @Post('consultations/:id/messages')
  @HttpCode(HttpStatus.OK)
  @UseGuards(IdentityGuard)
  async sendMessage(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() dto: SendMessageDto,
  ) {
    return {
      success: true,
      data: await this.consultationService.sendMessage(
        request.user.id,
        request.user.role,
        id,
        dto.content,
      ),
    };
  }
}
