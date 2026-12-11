import { pendingReceiptItems } from '../lib/offline-receipt';
import type { PendingSale } from '../store/offline.store';

const sale = (over: Partial<PendingSale>): PendingSale =>
  ({ id: 'p1', productName: 'rice', qtySold: 3, salePrice: '2', recordedAt: '', syncError: null, ...over }) as PendingSale;

describe('pendingReceiptItems — reprint before sync', () => {
  it('prices a sale at USD × rate, with the product carton size', () => {
    const [it] = pendingReceiptItems([sale({})], 2700, () => 12);
    expect(it).toMatchObject({ productName: 'rice', qty: 3, unitPriceFc: 5400, totalFc: 16200, piecesPerCarton: 12 });
  });

  it("a mini's sale prints the FC price they charged", () => {
    const [it] = pendingReceiptItems([sale({ salePriceFc: '6000' })], 2700, () => null);
    expect(it.unitPriceFc).toBe(6000);
    expect(it.totalFc).toBe(18000);
  });

  it('a whole-carton sale prints as cartons at the carton price', () => {
    const [it] = pendingReceiptItems(
      [sale({ productName: 'casserole', qtySold: 40, salePrice: '2.25', carton: { groupId: 'g1', cartonQty: 2, cartonPrice: '45' } })],
      2000,
      () => null,
    );
    expect(it).toMatchObject({ cartons: 2, piecesPerCarton: 20, cartonPriceFc: 90000, totalFc: 180000 });
  });

  it('names the size and leaves out sales rejected offline', () => {
    const items = pendingReceiptItems(
      [sale({ variantLabel: 'large' }), sale({ id: 'p2', rejectedOffline: { at: '' } })],
      1,
      () => 12,
    );
    expect(items).toHaveLength(1);
    expect(items[0].productName).toBe('rice · large');
    expect(items[0].piecesPerCarton).toBeNull();
  });
});
