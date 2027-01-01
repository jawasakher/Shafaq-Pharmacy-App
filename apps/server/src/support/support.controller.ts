import { Body,Controller,Get,Headers,Param,Post,Query,Req,UseGuards } from '@nestjs/common';
import { CustomerIdentityGuard } from '../identity/customer-identity.guard.js';
import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { CreateSupportDto,SupportMessageDto,SupportStatusDto } from './support.dto.js';
import { SupportService } from './support.service.js';

type Actor={user:{id:string}};
@Controller('api/v1/support/tickets')
@UseGuards(CustomerIdentityGuard,RolesGuard)
@Roles('CUSTOMER')
export class SupportController {
  constructor(private readonly service:SupportService){}
  @Get() async list(@Req() req:Actor,@Query('page') page?:string,@Query('limit') limit?:string){return {success:true,data:await this.service.list(req.user.id,'CUSTOMER',page,limit)};}
  @Post() async create(@Req() req:Actor,@Body() dto:CreateSupportDto,@Headers('idempotency-key') key?:string){return {success:true,data:await this.service.create(req.user.id,dto,key)};}
  @Get(':id') async detail(@Req() req:Actor,@Param('id') id:string){return {success:true,data:await this.service.detail(req.user.id,'CUSTOMER',id)};}
  @Post(':id/messages') async message(@Req() req:Actor,@Param('id') id:string,@Body() dto:SupportMessageDto,@Headers('idempotency-key') key?:string){return {success:true,data:await this.service.mutate(req.user.id,'CUSTOMER',id,dto,key,'MESSAGE')};}
}
@Controller('api/v1/admin/support/tickets')
@UseGuards(InternalIdentityGuard,RolesGuard)
@Roles('ADMIN')
export class AdminSupportController {
  constructor(private readonly service:SupportService){}
  @Get() async list(@Req() req:Actor,@Query('page') page?:string,@Query('limit') limit?:string,@Query('status') status?:string){return {success:true,data:await this.service.list(req.user.id,'ADMIN',page,limit,status)};}
  @Get(':id') async detail(@Req() req:Actor,@Param('id') id:string){return {success:true,data:await this.service.detail(req.user.id,'ADMIN',id)};}
  @Post(':id/messages') async message(@Req() req:Actor,@Param('id') id:string,@Body() dto:SupportMessageDto,@Headers('idempotency-key') key?:string){return {success:true,data:await this.service.mutate(req.user.id,'ADMIN',id,dto,key,'MESSAGE')};}
  @Post(':id/status') async status(@Req() req:Actor,@Param('id') id:string,@Body() dto:SupportStatusDto,@Headers('idempotency-key') key?:string){return {success:true,data:await this.service.mutate(req.user.id,'ADMIN',id,dto,key,'STATUS')};}
}
