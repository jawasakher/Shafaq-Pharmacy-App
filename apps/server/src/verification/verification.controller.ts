import { Body,Controller,Get,Param,Post,Query,Req,UseGuards } from '@nestjs/common';
import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { VerificationApplicationDto,VerificationDecisionDto } from './verification.dto.js';
import { VerificationService } from './verification.service.js';
type Actor={user:{id:string;role:string}};
@Controller('api/v1/verification')
@UseGuards(InternalIdentityGuard,RolesGuard)
@Roles('OWNER','PHARMACIST')
export class VerificationController {
  constructor(private readonly service:VerificationService){}
  @Get('mine') async mine(@Req() req:Actor){return {success:true,data:await this.service.mine(req.user.id,req.user.role)};}
  @Post('applications') async submit(@Req() req:Actor,@Body() dto:VerificationApplicationDto){return {success:true,data:await this.service.submit(req.user.id,req.user.role,dto)};}
}
@Controller('api/v1/admin/verification/applications')
@UseGuards(InternalIdentityGuard,RolesGuard)
@Roles('ADMIN')
export class AdminVerificationController {
  constructor(private readonly service:VerificationService){}
  @Get() async list(@Req() req:Actor,@Query('page') page?:string,@Query('limit') limit?:string,@Query('status') status?:string){return {success:true,data:await this.service.list(req.user.id,page,limit,status)};}
  @Get(':id') async detail(@Req() req:Actor,@Param('id') id:string){return {success:true,data:await this.service.detail(req.user.id,id)};}
  @Post(':id/decision') async decide(@Req() req:Actor,@Param('id') id:string,@Body() dto:VerificationDecisionDto){return {success:true,data:await this.service.decide(req.user.id,id,dto)};}
}
