import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AllowedFor } from '../common/decorators/allowed-for.decorator';
import { RequiresService } from '../common/decorators/requires-service.decorator';
import { CurrentActorContext } from '../common/decorators/current-actor-context.decorator';
import type { ActorContext } from '../common/types/actor-context';
import { MiniProfitsService } from './mini-profits.service';
import { WithdrawMiniProfitDto } from './dto/withdraw-mini-profit.dto';

@ApiTags('mini-profits')
@ApiBearerAuth('jwt')
@UseGuards(JwtAuthGuard)
@Controller('mini-profits')
export class MiniProfitsController {
  constructor(private readonly service: MiniProfitsService) {}

  @Get()
  @AllowedFor('OWNER')
  @RequiresService('withdrawals')
  @ApiOperation({
    summary: 'The mini profits drawer: collected, withdrawn, balance, per mini and per handover',
    description:
      'Profit minis hand over after their expenses, from handovers approved since the drawer existed. Apart from business cash.',
  })
  @ApiResponse({ status: 200, description: 'MiniProfitSummary' })
  summary(@CurrentActorContext() ctx: ActorContext) {
    return this.service.summary(ctx);
  }

  @Post('withdraw')
  @AllowedFor('OWNER')
  @RequiresService('withdrawals')
  @ApiOperation({ summary: 'Take money out of the mini profits drawer (FC, or USD at the System Selling Rate)' })
  @ApiResponse({ status: 201, description: 'Withdrawal recorded' })
  @ApiResponse({ status: 400, description: 'More than the drawer holds, or no rate for a USD withdrawal' })
  withdraw(@CurrentActorContext() ctx: ActorContext, @Body() dto: WithdrawMiniProfitDto) {
    return this.service.withdraw(ctx, dto);
  }
}
