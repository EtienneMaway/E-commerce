import { computeOfflineAllowance } from '../lib/mini-allowance';

/**
 * Offline mini expense limit: a % of the mini's PROFIT (sold above the price
 * agreed with the employer), not of the sales.
 */
describe('computeOfflineAllowance — share of profit', () => {
  // Agreed 10 USD a piece at a locked 2000 FC/USD = 20 000 FC owed per piece.
  const product = {
    productName: 'rice',
    unitCost: '10.0000',
    usdToFcRateSnapshot: '2000',
  } as never;
  const base = {
    snapshot: { pct: '30', soldFc: '0', profitFc: '10000', spentFc: '0' },
    cachedProducts: [product],
    pendingSales: [],
    pendingExpenses: [],
    snapshotRate: '2000',
  };
  const sale = (qty: number, priceFc: number) =>
    ({ id: 's', productName: 'rice', qtySold: qty, salePrice: String(priceFc / 2000), salePriceFc: String(priceFc), recordedAt: '', syncError: null }) as never;

  it('uses the profit already made at go-offline time', () => {
    const a = computeOfflineAllowance(base)!;
    expect(a.basis).toBe('PROFIT');
    expect(a.allowanceFc).toBe('3000.0000'); // 30% of 10 000
  });

  it('adds the profit of sales made offline (sold above the agreed price)', () => {
    // 2 pieces sold at 25 000 FC, owed 20 000 each → 10 000 FC profit.
    const a = computeOfflineAllowance({ ...base, pendingSales: [sale(2, 25000)] })!;
    expect(a.profitFc).toBe('20000.0000');
    expect(a.allowanceFc).toBe('6000.0000');
  });

  it('a sale at exactly the agreed price adds nothing to spend', () => {
    const a = computeOfflineAllowance({ ...base, snapshot: { ...base.snapshot, profitFc: '0' }, pendingSales: [sale(3, 20000)] })!;
    expect(a.profitFc).toBe('0.0000');
    expect(a.remainingFc).toBe('0.0000');
  });

  it('a voided synced sale gives back the profit it had added', () => {
    const a = computeOfflineAllowance({
      ...base,
      pendingRejections: [{ id: 'r', saleId: 'x', productName: 'rice', qtySold: 1, profitUsd: '2.5', recordedAt: '', syncError: null }] as never,
    })!;
    // 10 000 − 2.5 USD × 2000 = 5 000 FC
    expect(a.profitFc).toBe('5000.0000');
  });

  it('subtracts expenses queued offline from what is left', () => {
    const a = computeOfflineAllowance({
      ...base,
      pendingExpenses: [{ id: 'e', kind: 'mini', amount: '1000' }] as never,
    })!;
    expect(a.remainingFc).toBe('2000.0000');
  });
});
