import { Body,Controller,Get,Param,Post,Put,Query,Req,UseGuards } from '@nestjs/common';
import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { CatalogService } from './catalog.service.js';
import { CatalogDraftDto,CatalogReviewDto,StockUpdateDto } from './catalog.dto.js';
type Actor={user:{id:string;role:string}};
@Controller('api/v1/catalog')
export class CatalogController {
  constructor(private readonly service:CatalogService){}
  @Get('products')
  async list(@Query('q') q?:string,@Query('page') page?:string,@Query('limit') limit?:string,@Query('pharmacyId') pharmacyId?:string){
    return {success:true,data:await this.service.listPublic(q,page,limit,pharmacyId)};
  }
  @Post('products') @UseGuards(InternalIdentityGuard,RolesGuard) @Roles('ADMIN')
  async draft(@Req() req:Actor,@Body() dto:CatalogDraftDto){return {success:true,data:await this.service.draft(req.user.id,dto)};}
  @Post('products/:productId/review') @UseGuards(InternalIdentityGuard,RolesGuard) @Roles('PHARMACIST')
  async review(@Req() req:Actor,@Param('productId') id:string,@Body() dto:CatalogReviewDto){return {success:true,data:await this.service.review(req.user.id,id,dto.pharmacyId)};}
  @Post('products/:productId/approve') @UseGuards(InternalIdentityGuard,RolesGuard) @Roles('ADMIN')
  async approve(@Req() req:Actor,@Param('productId') id:string){return {success:true,data:await this.service.approve(req.user.id,id)};}
  @Post('products/:productId/retire') @UseGuards(InternalIdentityGuard,RolesGuard) @Roles('ADMIN')
  async retire(@Req() req:Actor,@Param('productId') id:string){return {success:true,data:await this.service.retire(req.user.id,id)};}
  @Get('pharmacies/:pharmacyId/stock') @UseGuards(InternalIdentityGuard,RolesGuard) @Roles('OWNER','PHARMACIST')
  async stock(@Req() req:Actor,@Param('pharmacyId') id:string,@Query('q') q?:string,@Query('page') page?:string,@Query('limit') limit?:string){
    return {success:true,data:await this.service.listStock(req.user.id,req.user.role,id,q,page,limit)};
  }
  @Put('pharmacies/:pharmacyId/stock/:productId') @UseGuards(InternalIdentityGuard,RolesGuard) @Roles('OWNER','PHARMACIST')
  async update(@Req() req:Actor,@Param('pharmacyId') id:string,@Param('productId') productId:string,@Body() dto:StockUpdateDto){
    return {success:true,data:await this.service.updateStock(req.user.id,req.user.role,id,productId,dto)};
  }
}
