import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MiniProfitWithdrawal, MiniSettlement } from '../entities';
import { CurrencyModule } from '../currency/currency.module';
import { MiniProfitsController } from './mini-profits.controller';
import { MiniProfitsService } from './mini-profits.service';

@Module({
  imports: [TypeOrmModule.forFeature([MiniSettlement, MiniProfitWithdrawal]), CurrencyModule],
  controllers: [MiniProfitsController],
  providers: [MiniProfitsService],
})
export class MiniProfitsModule {}
