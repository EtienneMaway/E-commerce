import { cartonCostOf, cartonKey, landingPrices, pieceKey } from './remembered-prices';

/** Where a give lands: at the recipient's last selling price, else the agreed one. */
describe('landingPrices', () => {
  const item = { agreedUnitPrice: '20.0000', variantId: null, groupId: null };

  it('first time: the agreed price', () => {
    expect(landingPrices(new Map(), item)).toEqual({ sellingPrice: '20.0000' });
  });

  it('next time: the last price they set', () => {
    expect(landingPrices(new Map([[pieceKey(null), '26.0000']]), item)).toEqual({ sellingPrice: '26.0000' });
  });

  it('an owner (merchant) keeps it even when the new agreed price is higher', () => {
    const remembered = new Map([[pieceKey(null), '18.0000']]);
    expect(landingPrices(remembered, { ...item, agreedUnitPrice: '22.0000' }).sellingPrice).toBe('18.0000');
  });

  it('a mini never starts below the new agreed price', () => {
    const remembered = new Map([[pieceKey(null), '18.0000']]);
    const agreedUp = { ...item, agreedUnitPrice: '22.0000' };
    expect(landingPrices(remembered, agreedUp, { floorAtAgreed: true }).sellingPrice).toBe('22.0000');
    // …but keeps a remembered price that is still above it.
    expect(landingPrices(new Map([[pieceKey(null), '26.0000']]), agreedUp, { floorAtAgreed: true }).sellingPrice).toBe('26.0000');
  });

  it('a size uses its own price, and the carton price comes along', () => {
    const remembered = new Map([
      [pieceKey('v1'), '7.0000'],
      [pieceKey('v2'), '9.0000'],
      [cartonKey('g1'), '150.0000'],
    ]);
    expect(landingPrices(remembered, { agreedUnitPrice: '5.0000', variantId: 'v2', groupId: 'g1' })).toEqual({
      sellingPrice: '9.0000',
      cartonPrice: '150.0000',
    });
  });

  it('a size never set before starts at the agreed price', () => {
    const remembered = new Map([[pieceKey('v1'), '7.0000']]);
    expect(landingPrices(remembered, { agreedUnitPrice: '5.0000', variantId: 'v3', groupId: 'g1' })).toEqual({
      sellingPrice: '5.0000',
    });
  });
});

describe('cartonCostOf', () => {
  it('adds each size: its highest agreed price × pieces per carton', () => {
    const cost = cartonCostOf([
      { variantId: 'v1', unitCost: '2.0000', piecesPerCarton: 12 },
      { variantId: 'v1', unitCost: '2.5000', piecesPerCarton: 12 }, // a later, dearer give
      { variantId: 'v2', unitCost: '3.0000', piecesPerCarton: 8 },
    ]);
    expect(cost.toFixed(4)).toBe('54.0000'); // 2.5×12 + 3×8
  });
});
