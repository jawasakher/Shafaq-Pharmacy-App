import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsIn } from 'class-validator';
import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { AdminService } from './admin.service.js';

class ApprovalDto {
  @IsIn(['APPROVED', 'REJECTED', 'SUSPENDED'])
  approvalStatus!: 'APPROVED' | 'REJECTED' | 'SUSPENDED';
}
const paging = (page?: string, limit?: string) => {
  const p = page ?? '1',
    l = limit ?? '20';
  if (
    !/^[1-9]\d*$/.test(p) ||
    !/^[1-9]\d*$/.test(l) ||
    Number(p) > 100000 ||
    Number(l) > 50
  )
    throw new BadRequestException('Invalid pagination');
  return { page: Number(p), limit: Number(l) };
};
@Controller('api/v1/admin')
@UseGuards(InternalIdentityGuard, RolesGuard)
@Roles('ADMIN')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}
  @Get('dashboard/metrics')
  async metrics() {
    return {
      success: true,
      data: await this.adminService.getDashboardMetrics(),
    };
  }
  @Get('audit-logs')
  async auditLogs(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      success: true,
      data: await this.adminService.getAuditLogs(paging(page, limit)),
    };
  }
  @Get('transfers')
  async transfers(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      success: true,
      data: await this.adminService.getTransfers(paging(page, limit)),
    };
  }
  @Get('deliveries')
  async deliveries(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      success: true,
      data: await this.adminService.getDeliveries(paging(page, limit)),
    };
  }
  @Get('consultations')
  async consultations(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      success: true,
      data: await this.adminService.getConsultations(paging(page, limit)),
    };
  }
  @Get('users')
  async users(@Query('page') page?: string, @Query('limit') limit?: string) {
    return {
      success: true,
      data: await this.adminService.getUsers(paging(page, limit)),
    };
  }
  @Get('orders')
  async orders(@Query('page') page?: string, @Query('limit') limit?: string) {
    return {
      success: true,
      data: await this.adminService.getOrders(paging(page, limit)),
    };
  }
  @Get('pharmacies')
  async pharmacies(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return {
      success: true,
      data: await this.adminService.getPharmacies(paging(page, limit)),
    };
  }
  @Get('drivers')
  async drivers(@Query('page') page?: string, @Query('limit') limit?: string) {
    return {
      success: true,
      data: await this.adminService.getDrivers(paging(page, limit)),
    };
  }
  @Patch('pharmacies/:id/approval')
  async pharmacyApproval(
    @Param('id') id: string,
    @Body() dto: ApprovalDto,
    @Req() req: { user: { id: string } },
  ) {
    return {
      success: true,
      data: await this.adminService.changePharmacyApproval(
        id,
        dto.approvalStatus,
        req.user.id,
      ),
    };
  }
  @Patch('drivers/:id/approval')
  async driverApproval(
    @Param('id') id: string,
    @Body() dto: ApprovalDto,
    @Req() req: { user: { id: string } },
  ) {
    return {
      success: true,
      data: await this.adminService.changeDriverApproval(
        id,
        dto.approvalStatus,
        req.user.id,
      ),
    };
  }
}
