import {
    Body,
    Controller,
    Get,
    Headers,
    HttpCode,
    HttpStatus,
    Param,
    Post,
    Req,
    Query,
    UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import {randomUUID} from 'node:crypto';

import { CustomerIdentityGuard } from '../identity/customer-identity.guard.js';
import { InternalIdentityGuard } from '../identity/internal-identity.guard.js';
import { RolesGuard } from '../identity/roles.guard.js';
import { Roles } from '../identity/roles.decorator.js';
import { MedicationSafetyReviewDto } from './dto/medication-safety-review.dto.js';
import { CreateOrderDto } from './dto/create-order.dto.js';
import { PharmacyQuoteDto } from './dto/pharmacy-quote.dto.js';
import { TransferOrderDto } from './dto/transfer-order.dto.js';
import { PriceResponseDto } from './dto/price-response.dto.js';
import { OrdersService } from './orders.service.js';

type AuthenticatedRequest = Request & {
    user: {
        id: string;
        role: string;
    };
};

@Controller('api/v1/orders')
export class OrdersController {
    constructor(
        private readonly ordersService: OrdersService,
    ) {}

    @Post()
    @UseGuards(CustomerIdentityGuard, RolesGuard)
    @Roles('CUSTOMER')
    async createOrder(
        @Req() request: AuthenticatedRequest,
        @Body() dto: CreateOrderDto,
        @Headers('idempotency-key') idempotencyKey: string | undefined,
    ) {
        return this.ordersService.createOrder(
            request.user.id,
            dto,
            idempotencyKey,
        );
    }

    @Get()
    @UseGuards(CustomerIdentityGuard, RolesGuard)
    @Roles('CUSTOMER')
    listOrders(@Req() request: AuthenticatedRequest,@Query('cursor') cursor?:string,@Query('limit') limit?:string,@Query('status') status?:string) {
        return this.ordersService.listCustomerOrders(request.user.id,cursor,limit,status);
    }

    @Post('submission-status')
    @HttpCode(HttpStatus.OK)
    @UseGuards(CustomerIdentityGuard, RolesGuard)
    @Roles('CUSTOMER')
    submissionStatus(@Req() request: AuthenticatedRequest, @Headers('idempotency-key') key?: string) {
        return this.ordersService.getSubmissionStatus(request.user.id, key);
    }

    @Post('submission-abandon')
    @HttpCode(HttpStatus.OK)
    @UseGuards(CustomerIdentityGuard, RolesGuard)
    @Roles('CUSTOMER')
    abandonSubmission(@Req() request: AuthenticatedRequest, @Headers('idempotency-key') key?: string) {
        return this.ordersService.abandonSubmission(request.user.id, key);
    }

    @Get(':orderId')
    @UseGuards(CustomerIdentityGuard, RolesGuard)
    @Roles('CUSTOMER')
    getOrder(@Req() request: AuthenticatedRequest, @Param('orderId') orderId: string) {
        return this.ordersService.getCustomerOrder(request.user.id, orderId);
    }

    @Get(':orderId/assignments')
    @UseGuards(CustomerIdentityGuard, RolesGuard)
    @Roles('CUSTOMER')
    async getAssignmentHistory(@Req() request:AuthenticatedRequest,@Param('orderId') orderId:string) {
        return {success:true,requestId:randomUUID(),data:{items:await this.ordersService.customerAssignmentHistory(request.user.id,orderId)}};
    }

    @Post(':orderId/prepare')
    @HttpCode(HttpStatus.OK)
    @UseGuards(InternalIdentityGuard, RolesGuard)
    @Roles('OWNER', 'PHARMACIST')
    prepareOrder(@Req() request: AuthenticatedRequest, @Param('orderId') orderId: string) {
        return this.ordersService.advancePreparation(orderId, request.user.id, 'PHARMACY_PREPARING', this.requestId(request));
    }

    @Post(':orderId/ready')
    @HttpCode(HttpStatus.OK)
    @UseGuards(InternalIdentityGuard, RolesGuard)
    @Roles('OWNER', 'PHARMACIST')
    readyOrder(@Req() request: AuthenticatedRequest, @Param('orderId') orderId: string) {
        return this.ordersService.advancePreparation(orderId, request.user.id, 'READY_FOR_PICKUP', this.requestId(request));
    }

    @Post(':orderId/price-response')
    @HttpCode(HttpStatus.OK)
    @UseGuards(CustomerIdentityGuard, RolesGuard)
    @Roles('CUSTOMER')
    async priceResponse(
        @Req() request: AuthenticatedRequest,
        @Param('orderId') orderId: string,
        @Body() dto: PriceResponseDto,
    ) {
        return this.ordersService.respondToPrice(
            orderId,
            request.user.id,
            dto.decision,
            dto.currencyUnit,
        );
    }

    @Post(':orderId/transfer')
    @UseGuards(InternalIdentityGuard, RolesGuard)
    @Roles('OWNER', 'PHARMACIST')
    async transferOrder(
        @Req() request: AuthenticatedRequest,
        @Param('orderId') orderId: string,
        @Body() _dto: TransferOrderDto,
    ) {
        return this.ordersService.requestOrderTransfer(
            orderId,
            request.user.id,
            this.requestId(request),
        );
    }

    @Post(':orderId/review')
    @HttpCode(HttpStatus.OK)
    @UseGuards(InternalIdentityGuard, RolesGuard)
    @Roles('OWNER', 'PHARMACIST')
    async startReview(
        @Req() request: AuthenticatedRequest,
        @Param('orderId') orderId: string,
    ) {
        return this.ordersService.startPharmacyReview(
            orderId,
            request.user.id,
        );
    }

    @Post(':orderId/items/:itemId/safety-review')
    @HttpCode(HttpStatus.OK)
    @UseGuards(InternalIdentityGuard, RolesGuard)
    @Roles('PHARMACIST')
    reviewMedicationItem(
        @Req() request: AuthenticatedRequest,
        @Param('orderId') orderId: string,
        @Param('itemId') itemId: string,
        @Body() dto: MedicationSafetyReviewDto,
    ) {
        return this.ordersService.reviewMedicationItem(orderId, itemId, request.user.id, dto, this.requestId(request));
    }

    @Post(':orderId/quote')
    @HttpCode(HttpStatus.OK)
    @UseGuards(InternalIdentityGuard, RolesGuard)
    @Roles('OWNER', 'PHARMACIST')
    async quoteOrder(
        @Req() request: AuthenticatedRequest,
        @Param('orderId') orderId: string,
        @Body() dto: PharmacyQuoteDto,
    ) {
        return this.ordersService.quotePharmacyOrder(
            orderId,
            request.user.id,
            dto,
            this.requestId(request),
        );
    }

    private requestId(request: AuthenticatedRequest) {
        const value = request.headers['x-request-id'];
        return Array.isArray(value) ? value[0] : value;
    }
}
