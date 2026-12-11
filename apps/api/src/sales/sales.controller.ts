import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { SalesService } from './sales.service';
import { RecordSaleDto } from './dto/record-sale.dto';
import { UpdateSaleClientDto } from './dto/update-sale-client.dto';
import { RejectSaleDto } from './dto/reject-sale.dto';
import { ReceiptsFilterDto, ReceiptsPage } from './dto/receipts.dto';
import { AmendSaleDto } from './dto/amend-sale.dto';
import {
  SalesFilterDto,
  SalesSummaryFilterDto,
  TopProductsFilterDto,
} from './dto/sales-filter.dto';
import { PriceGuardWarningDto } from './dto/price-guard-warning.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AllowedFor } from '../common/decorators/allowed-for.decorator';
import { RequiresService } from '../common/decorators/requires-service.decorator';
import { CurrentActorContext } from '../common/decorators/current-actor-context.decorator';
import type { ActorContext } from '../common/types/actor-context';

@ApiTags('sales')
@ApiBearerAuth('jwt')
@UseGuards(JwtAuthGuard)
@Controller('sales')
export class SalesController {
  constructor(private readonly salesService: SalesService) {}

  @Post()
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.record')
  @ApiOperation({
    summary: 'Record a sale',
    description:
      'Enforces price guard (returns 422 if selling at/below cost) and ' +
      'stock priority (SUPPLIER stock deducted before PERSONAL). ' +
      'Send confirmedOverride: true to bypass the price guard after receiving the warning. ' +
      'For employees: returns 422 DISCOUNT_REASON_REQUIRED if submitted price is below owner\'s standard, requiring discountReason on retry. ' +
      'Submitting above standard is silently capped to standard.',
  })
  @ApiResponse({ status: 201, description: 'Sale recorded successfully' })
  @ApiResponse({
    status: 422,
    type: PriceGuardWarningDto,
    description: 'Price guard or discount-reason warning',
  })
  @ApiResponse({ status: 400, description: 'Insufficient stock or product not found' })
  recordSale(@CurrentActorContext() ctx: ActorContext, @Body() dto: RecordSaleDto) {
    return this.salesService.recordSale(ctx, dto);
  }

  @Get()
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.history')
  @ApiOperation({ summary: 'List sales history with optional filters' })
  @ApiResponse({ status: 200, description: 'Paginated sales list with total count' })
  findAll(@CurrentActorContext() ctx: ActorContext, @Query() filter: SalesFilterDto) {
    return this.salesService.findAll(ctx, filter);
  }

  @Get('top-products')
  @RequiresService('sales.analytics')
  @ApiOperation({
    summary: 'Get top sold products ranked by quantity, revenue, or profit',
  })
  @ApiResponse({ status: 200, description: 'Ranked product list' })
  topProducts(@CurrentActorContext() ctx: ActorContext, @Query() filter: TopProductsFilterDto) {
    return this.salesService.topProducts(ctx, filter);
  }

  @Get('profit-summary')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE')
  @RequiresService('sales.analytics')
  @ApiOperation({
    summary: 'Aggregate direct-sales profit for a period or date range',
    description:
      'Returns sales count, quantity, revenue (what was sold for), cost (the bought price / COGS), ' +
      'and profit over the chosen period (today / week / month / all) or a custom dateFrom–dateTo range. ' +
      'Powers the dashboard "today\'s profit" and date-range profit views.',
  })
  @ApiResponse({ status: 200, description: 'Profit summary for the range' })
  profitSummary(
    @CurrentActorContext() ctx: ActorContext,
    @Query() filter: SalesSummaryFilterDto,
  ) {
    return this.salesService.profitSummary(ctx, filter);
  }

  @Get('receipts')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.history')
  @ApiOperation({
    summary: 'Sales history, one row per receipt',
    description:
      'Each receipt: number, date, seller, client, line and piece counts, total paid and total profit. ' +
      'Same filters as GET /sales; `q` finds receipts by product, client name/phone or receipt number. ' +
      'Page 1 also returns whole-filter totals.',
  })
  @ApiResponse({ status: 200, type: ReceiptsPage })
  findReceipts(@CurrentActorContext() ctx: ActorContext, @Query() filter: ReceiptsFilterDto) {
    return this.salesService.findReceipts(ctx, filter);
  }

  @Get('receipts/:receiptId')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.history')
  @ApiOperation({ summary: 'Every line of one receipt, live and voided, for the receipt popup' })
  @ApiResponse({ status: 404, description: 'No such receipt on these books' })
  findReceipt(@CurrentActorContext() ctx: ActorContext, @Param('receiptId') receiptId: string) {
    return this.salesService.findReceipt(ctx, receiptId);
  }

  @Post('receipts/:receiptId/reject')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.record')
  @ApiOperation({
    summary: 'Reject a whole receipt recorded by mistake',
    description:
      'Voids every live line and returns its pieces to the lots they came off, in one transaction — all or ' +
      'nothing. Same rules as rejecting one sale; lines already voided are skipped (safe to replay).',
  })
  @ApiResponse({ status: 201, description: 'Receipt rejected and stock restored' })
  @ApiResponse({ status: 404, description: 'No such receipt on these books' })
  @ApiResponse({ status: 409, description: 'Mini employee: handover pending, or the sales are already settled' })
  rejectReceipt(
    @CurrentActorContext() ctx: ActorContext,
    @Param('receiptId') receiptId: string,
    @Body() dto: RejectSaleDto,
  ) {
    return this.salesService.rejectReceipt(ctx, receiptId, dto);
  }

  @Get('by-receipt/:receiptId')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.history')
  @ApiOperation({
    summary: 'Fetch every sale row sharing a receipt id',
    description:
      'Reconstructs the original multi-item receipt for reprint — taps a single sales row, returns all siblings.',
  })
  findByReceipt(
    @CurrentActorContext() ctx: ActorContext,
    @Param('receiptId') receiptId: string,
  ) {
    return this.salesService.findByReceipt(ctx, receiptId);
  }

  @Patch(':id/client')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.history')
  @ApiOperation({
    summary: 'Attach (or update) buyer name + phone on a recorded sale',
    description:
      'The mobile receipt prompt captures the buyer details after the sale is recorded. ' +
      'When the sale carries a receiptId, propagates the client info to every sibling row so the whole receipt is searchable later.',
  })
  updateClient(
    @CurrentActorContext() ctx: ActorContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSaleClientDto,
  ) {
    return this.salesService.updateClient(ctx, id, dto);
  }

  @Post(':id/reject')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.record')
  @ApiOperation({
    summary: 'Reject a sale recorded by mistake',
    description:
      'Keeps the row (listed under GET /sales?status=rejected), restores its quantity to the lot it came off as a ' +
      'SALE_REJECTED stock movement, and removes it from every revenue, profit, cash and handover figure. ' +
      'Idempotent — rejecting an already-rejected sale returns it unchanged. A mini employee may only reject ' +
      'within the cycle they have not handed over yet.',
  })
  @ApiResponse({ status: 201, description: 'Sale rejected and stock restored' })
  @ApiResponse({ status: 404, description: 'Sale not found on these books' })
  @ApiResponse({
    status: 409,
    description: 'Mini employee: handover pending, or the sale is already settled',
  })
  rejectSale(
    @CurrentActorContext() ctx: ActorContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectSaleDto,
  ) {
    return this.salesService.rejectSale(ctx, id, dto);
  }

  @Post(':id/amend')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('sales.record')
  @ApiOperation({
    summary: 'Amend a sale recorded with the wrong quantity or price (same day, by the seller)',
    description:
      'Voids the original sale (restoring its stock) and re-records a corrected sale in one atomic ' +
      'transaction. Allowed only on the day the sale was recorded, and only by the person who recorded ' +
      'it. The body is the corrected sale (same shape as recording one); selling below cost returns the ' +
      'usual 422 price-guard warning — resend with confirmedOverride: true to proceed.',
  })
  @ApiResponse({ status: 201, description: 'Sale amended; original voided and corrected sale recorded' })
  @ApiResponse({ status: 403, description: 'Not the person who recorded the sale' })
  @ApiResponse({ status: 404, description: 'Sale not found on these books' })
  @ApiResponse({ status: 409, description: 'Not the same day, already voided, or a mini handover is sealed' })
  @ApiResponse({ status: 422, description: 'Corrected price is at or below cost (price-guard warning)' })
  amendSale(
    @CurrentActorContext() ctx: ActorContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AmendSaleDto,
  ) {
    return this.salesService.amendSale(ctx, id, dto);
  }
}
