import { givePercent, discountedPrice, recordedDiscount, totalGiveDiscount } from '../lib/give-discount';

const cfg = { enabled: true, halfDozenPercent: '3', dozenPercent: '5', cartonPercent: '8' };

describe('give discount (same rule as the API)', () => {
  it('each product gets the highest tier its quantity reaches', () => {
    expect(givePercent(4, 24, cfg)).toBe(0);
    expect(givePercent(6, 24, cfg)).toBe(3);
    expect(givePercent(12, 24, cfg)).toBe(5);
    expect(givePercent(30, 24, cfg)).toBe(8);
  });
  it('nothing when discounts are off', () => {
    expect(givePercent(30, 24, { ...cfg, enabled: false })).toBe(0);
  });
  it('the preview total matches the recorded total', () => {
    const lines = [
      { price: 2.5, qty: 30, piecesPerCarton: 24 },
      { price: 2.5, qty: 4, piecesPerCarton: null },
    ];
    expect(totalGiveDiscount(lines, cfg)).toBeCloseTo(6); // 30 × 0.20
    expect(discountedPrice(2.5, 8)).toBe(2.3);
    expect(
      recordedDiscount([
        { quantity: 30, price: '2.3000', originalPrice: '2.5000' },
        { quantity: 4, price: '2.5000', originalPrice: null },
      ]),
    ).toBeCloseTo(6);
  });
});
