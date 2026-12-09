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
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AllowedFor } from '../common/decorators/allowed-for.decorator';
import { RequiresService } from '../common/decorators/requires-service.decorator';
import { CurrentActorContext } from '../common/decorators/current-actor-context.decorator';
import type { ActorContext } from '../common/types/actor-context';
import { ConsignmentsService, type LastGivenPrice } from './consignments.service';
import { CreateConsignmentDto } from './dto/create-consignment.dto';
import { ConsignmentRequest } from '../entities';
import { ListConsignmentsDto } from './dto/list-consignments.dto';
import type { Paginated } from '../common/pagination';

@ApiTags('consignments')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('consignments')
export class ConsignmentsController {
  constructor(private readonly consignmentsService: ConsignmentsService) {}

  // ─── Supplier actions ──────────────────────────────────────────────────────

  @Post()
  @RequiresService('consignments.send')
  @ApiOperation({ summary: 'Send a consignment request to a debtor (supplier action)' })
  @ApiResponse({ status: 201, type: ConsignmentRequest, description: 'Request created with PENDING status' })
  @ApiResponse({ status: 400, description: 'Insufficient stock or invalid debtor' })
  @ApiResponse({ status: 422, description: 'DISCOUNT_REASON_REQUIRED — employee priced below owner\'s standard without a reason' })
  create(
    @CurrentActorContext() ctx: ActorContext,
    @Body() dto: CreateConsignmentDto,
  ): Promise<ConsignmentRequest> {
    return this.consignmentsService.create(ctx, dto);
  }

  @Get('outgoing')
  @RequiresService('consignments.send')
  @ApiOperation({ summary: 'List consignment requests sent by the current user (as supplier). Send `page` for a paginated envelope.' })
  @ApiResponse({ status: 200, type: [ConsignmentRequest] })
  findOutgoing(
    @CurrentActorContext() ctx: ActorContext,
    @Query() query: ListConsignmentsDto,
  ): Promise<ConsignmentRequest[] | Paginated<ConsignmentRequest>> {
    return this.consignmentsService.findOutgoing(ctx, query);
  }

  @Get('last-prices')
  @RequiresService('consignments.send')
  @ApiOperation({
    summary: 'Last price each product was given to one recipient at (defaults for the next give)',
    description:
      'Per product, and per size for sized products. Read from this business\'s give history ' +
      '(this branch, or every branch under All branches). Products never given to them are absent.',
  })
  @ApiResponse({ status: 200, description: '[{ productName, variantId, agreedUnitPrice, givenAt }]' })
  lastPrices(
    @CurrentActorContext() ctx: ActorContext,
    @Query('debtorUserId', new ParseUUIDPipe()) debtorUserId: string,
  ): Promise<LastGivenPrice[]> {
    return this.consignmentsService.lastPrices(ctx, debtorUserId);
  }

  @Patch(':id/cancel')
  @RequiresService('consignments.send')
  @ApiOperation({ summary: 'Cancel a PENDING consignment request (supplier action)' })
  @ApiResponse({ status: 200, type: ConsignmentRequest })
  @ApiResponse({ status: 400, description: 'Request is not PENDING' })
  @ApiResponse({ status: 403, description: 'Not your consignment request' })
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActorContext() ctx: ActorContext,
  ): Promise<ConsignmentRequest> {
    return this.consignmentsService.cancel(ctx, id);
  }

  // ─── Debtor actions ────────────────────────────────────────────────────────

  @Get('incoming')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('consignments.receive')
  @ApiOperation({ summary: 'List consignment requests sent to the current user (as debtor). Send `page` for a paginated envelope.' })
  @ApiResponse({ status: 200, type: [ConsignmentRequest] })
  findIncoming(
    @CurrentActorContext() ctx: ActorContext,
    @Query() query: ListConsignmentsDto,
  ): Promise<ConsignmentRequest[] | Paginated<ConsignmentRequest>> {
    return this.consignmentsService.findIncoming(ctx, query);
  }

  @Patch(':id/confirm')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('consignments.receive')
  @ApiOperation({
    summary: 'Confirm receipt of a consignment (debtor action)',
    description:
      'Atomically deducts stock from supplier, creates inventory entries on both sides, and upserts the DebtorCredit record.',
  })
  @ApiResponse({ status: 200, type: ConsignmentRequest, description: 'Status set to ACCEPTED' })
  @ApiResponse({ status: 400, description: 'Insufficient stock or not PENDING' })
  @ApiResponse({ status: 403, description: 'Consignment not addressed to you' })
  confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActorContext() ctx: ActorContext,
  ): Promise<ConsignmentRequest> {
    return this.consignmentsService.confirm(ctx, id);
  }

  @Patch(':id/reject')
  @AllowedFor('OWNER', 'FULL_EMPLOYEE', 'MINI_EMPLOYEE')
  @RequiresService('consignments.receive')
  @ApiOperation({ summary: 'Reject a PENDING consignment request (debtor action)' })
  @ApiResponse({ status: 200, type: ConsignmentRequest, description: 'Status set to REJECTED' })
  @ApiResponse({ status: 400, description: 'Request is not PENDING' })
  @ApiResponse({ status: 403, description: 'Consignment not addressed to you' })
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActorContext() ctx: ActorContext,
  ): Promise<ConsignmentRequest> {
    return this.consignmentsService.reject(ctx, id);
  }
}
