import { Body, Controller, Post } from '@nestjs/common';
import { PaymentsService } from './payments.service.js';

@Controller('api/v1/payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('webhook')
  async handleWebhook(@Body() payload: unknown) {
    return this.paymentsService.handleWebhook(payload);
  }
}
