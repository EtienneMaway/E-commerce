import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import Decimal from 'decimal.js';
import { Not, IsNull, Repository } from 'typeorm';
import { MiniProfitWithdrawal, MiniSettlement, MiniSettlementStatus } from '../entities';
import type { ActorContext } from '../common/types/actor-context';
import { readScope, writeScope } from '../common/shop-scope';
import { CurrencyService } from '../currency/currency.service';
import { WithdrawMiniProfitDto } from './dto/withdraw-mini-profit.dto';

export interface MiniProfitHandover {
  id: string;
  approvedAt: string;
  profitFc: string;
}

export interface MiniProfitByMini {
  miniId: string;
  name: string | null;
  username: string;
  totalFc: string;
  handovers: MiniProfitHandover[];
}

export interface MiniProfitSummary {
  collectedFc: string;
  withdrawnFc: string;
  balanceFc: string;
  /**
   * FC per USD for the drawer's dollar figures: the Current Market Rate (what
   * exchanging FC for dollars costs), else the System Selling Rate when no
   * market rate is set. `rateKind` says which.
   */
  usdToFcRate: string | null;
  rateKind: 'market' | 'system' | null;
  minis: MiniProfitByMini[];
  withdrawals: {
    id: string;
    createdAt: string;
    amountFc: string;
    currency: 'FC' | 'USD';
    amount: string;
    usdToFcRate: string | null;
    note: string | null;
    actor: { id: string; username: string } | null;
  }[];
}

/**
 * The "Mini profits" drawer: the profit minis hand over (after their expenses),
 * stamped on each handover approved since the drawer existed, minus what was
 * taken out. Apart from business cash and owner withdrawals.
 */
@Injectable()
export class MiniProfitsService {
  constructor(
    @InjectRepository(MiniSettlement) private readonly settlementRepo: Repository<MiniSettlement>,
    @InjectRepository(MiniProfitWithdrawal) private readonly withdrawalRepo: Repository<MiniProfitWithdrawal>,
    private readonly currencyService: CurrencyService,
  ) {}

  async summary(ctx: ActorContext): Promise<MiniProfitSummary> {
    const [settlements, withdrawals, rate] = await Promise.all([
      this.settlementRepo.find({
        where: { ...readScope(ctx), status: MiniSettlementStatus.APPROVED, profitHandedFc: Not(IsNull()) },
        relations: { mini: true },
        order: { approvedAt: 'DESC' },
      }),
      this.withdrawalRepo.find({ where: readScope(ctx), relations: { actor: true }, order: { createdAt: 'DESC' } }),
      this.currencyService.getRate(ctx.orgId),
    ]);

    const byMini = new Map<string, MiniProfitByMini & { total: Decimal }>();
    let collected = new Decimal(0);
    for (const s of settlements) {
      const fc = new Decimal(s.profitHandedFc ?? 0);
      collected = collected.plus(fc);
      const m = byMini.get(s.miniId) ?? {
        miniId: s.miniId,
        name: s.mini?.name ?? null,
        username: s.mini?.username ?? '',
        totalFc: '0',
        total: new Decimal(0),
        handovers: [],
      };
      m.total = m.total.plus(fc);
      m.handovers.push({ id: s.id, approvedAt: (s.approvedAt ?? s.createdAt).toISOString(), profitFc: fc.toFixed(4) });
      byMini.set(s.miniId, m);
    }
    const withdrawn = withdrawals.reduce((sum, w) => sum.plus(new Decimal(w.amountFc)), new Decimal(0));

    const { rate: usdRate, kind: rateKind } = this.dollarRate(rate);
    return {
      collectedFc: collected.toFixed(4),
      withdrawnFc: withdrawn.toFixed(4),
      balanceFc: collected.minus(withdrawn).toFixed(4),
      usdToFcRate: usdRate,
      rateKind,
      minis: [...byMini.values()]
        .sort((a, b) => b.total.comparedTo(a.total))
        .map(({ total, ...m }) => ({ ...m, totalFc: total.toFixed(4) })),
      withdrawals: withdrawals.map((w) => ({
        id: w.id,
        createdAt: w.createdAt.toISOString(),
        amountFc: w.amountFc,
        currency: w.currency,
        amount: w.amount,
        usdToFcRate: w.usdToFcRate,
        note: w.note,
        actor: w.actor ? { id: w.actor.id, username: w.actor.username } : null,
      })),
    };
  }

  /** Dollars here are bought at the Current Market Rate; the System Rate only when no market rate is set. */
  private dollarRate(
    row: { usdToFcRate?: string | null; sellingRate?: string | null } | null,
  ): { rate: string | null; kind: 'market' | 'system' | null } {
    if (row?.sellingRate && Number(row.sellingRate) > 0) return { rate: row.sellingRate, kind: 'market' };
    if (row?.usdToFcRate && Number(row.usdToFcRate) > 0) return { rate: row.usdToFcRate, kind: 'system' };
    return { rate: null, kind: null };
  }

  /** Take money out of the drawer; never more than its balance at this branch. */
  async withdraw(ctx: ActorContext, dto: WithdrawMiniProfitDto): Promise<MiniProfitWithdrawal> {
    const amount = new Decimal(dto.amount);
    if (amount.lte(0)) throw new BadRequestException('The amount must be more than zero');
    let rate: string | null = null;
    let amountFc = amount;
    if (dto.currency === 'USD') {
      rate = this.dollarRate(await this.currencyService.getRate(ctx.orgId)).rate;
      if (!rate) throw new BadRequestException('Set the Current Market Rate first to withdraw in USD');
      amountFc = amount.mul(rate);
    }
    const scope = writeScope(ctx);
    const { balanceFc } = await this.summary({ ...ctx, shopId: scope.shopId });
    if (amountFc.gt(balanceFc)) {
      throw new BadRequestException(
        `That is more than the mini profits drawer holds (${new Decimal(balanceFc).toFixed(0)} FC).`,
      );
    }
    return this.withdrawalRepo.save(
      this.withdrawalRepo.create({
        ...scope,
        amountFc: amountFc.toFixed(4),
        currency: dto.currency,
        amount: amount.toFixed(4),
        usdToFcRate: rate,
        note: dto.note?.trim() || null,
        actorId: ctx.actorId,
      }),
    );
  }
}
