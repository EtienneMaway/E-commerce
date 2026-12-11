import { BadRequestException } from '@nestjs/common';
import { MiniProfitsService } from './mini-profits.service';
import { testCtx } from '../common/testing/actor-context.fixture';

/** The drawer: collected − withdrawn = balance; withdrawals never overdraw it. */
function build(opts: { settlements?: unknown[]; withdrawals?: unknown[]; rate?: string | null } = {}) {
  const saved: unknown[] = [];
  const settlementRepo = { find: jest.fn(async () => opts.settlements ?? []) };
  const withdrawalRepo = {
    find: jest.fn(async () => opts.withdrawals ?? []),
    create: jest.fn((o: unknown) => o),
    save: jest.fn(async (o: unknown) => (saved.push(o), o)),
  };
  const currency = {
    getRate: jest.fn(async () =>
      opts.rate === null ? null : { usdToFcRate: '2700', sellingRate: opts.rate === undefined ? '2900' : opts.rate },
    ),
  };
  const service = new MiniProfitsService(settlementRepo as never, withdrawalRepo as never, currency as never);
  return { service, saved };
}

const handover = (miniId: string, fc: string, day: number) => ({
  id: `h-${miniId}-${day}`,
  miniId,
  mini: { name: miniId.toUpperCase(), username: miniId },
  profitHandedFc: fc,
  approvedAt: new Date(2026, 11, day),
  createdAt: new Date(2026, 11, day),
});

describe('MiniProfitsService', () => {
  const ctx = testCtx();

  it('adds up what each mini handed over, minus withdrawals', async () => {
    const { service } = build({
      settlements: [handover('ali', '30000', 12), handover('bea', '20000', 12), handover('ali', '10000', 13)],
      withdrawals: [{ id: 'w1', amountFc: '15000', createdAt: new Date(), currency: 'FC', amount: '15000', usdToFcRate: null, note: null, actor: null }],
    });
    const s = await service.summary(ctx);
    expect(s.collectedFc).toBe('60000.0000');
    expect(s.withdrawnFc).toBe('15000.0000');
    expect(s.balanceFc).toBe('45000.0000');
    expect(s.minis.map((m) => [m.username, m.totalFc, m.handovers.length])).toEqual([
      ['ali', '40000.0000', 2],
      ['bea', '20000.0000', 1],
    ]);
  });

  it('dollars use the Current Market Rate, and say so', async () => {
    const { service, saved } = build({ settlements: [handover('ali', '60000', 12)], rate: '2900' });
    expect(await service.summary(ctx)).toMatchObject({ usdToFcRate: '2900', rateKind: 'market' });
    await service.withdraw(ctx, { currency: 'USD', amount: '20' });
    expect(saved[0]).toMatchObject({ amountFc: '58000.0000', currency: 'USD', amount: '20.0000', usdToFcRate: '2900' });
  });

  it('falls back to the System Selling Rate when no market rate is set', async () => {
    const { service } = build({ settlements: [handover('ali', '60000', 12)], rate: '' });
    expect(await service.summary(ctx)).toMatchObject({ usdToFcRate: '2700', rateKind: 'system' });
  });

  it('cannot take out more than the drawer holds', async () => {
    const { service } = build({ settlements: [handover('ali', '10000', 12)] });
    await expect(service.withdraw(ctx, { currency: 'FC', amount: '10001' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a USD withdrawal needs a rate', async () => {
    const { service } = build({ settlements: [handover('ali', '10000', 12)], rate: null });
    await expect(service.withdraw(ctx, { currency: 'USD', amount: '1' })).rejects.toThrow('Current Market Rate');
  });
});
