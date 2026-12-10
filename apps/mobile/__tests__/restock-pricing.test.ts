import {
  cartonCostOf,
  percentsOf,
  piecesFrom,
  sellingFor,
  totalPercent,
  type RestockBase,
} from '../lib/restock-pricing';

const base = (over: Partial<RestockBase> = {}): RestockBase => ({
  unitCost: '10.0000',
  sellingPrice: '13.0000',
  cartonPrice: '120.0000',
  piecesPerCarton: 12,
  markupPercent: '20.0000',
  taxPercent: '5.0000',
  transportPercent: '5.0000',
  ...over,
});

describe('restock pricing', () => {
  it('reuses the remembered percentages', () => {
    expect(percentsOf(base())).toEqual({
      percents: { markup: 20, tax: 5, transport: 5 },
      derived: false,
    });
  });

  it('derives the whole margin as markup for products priced before percentages were stored', () => {
    const r = percentsOf(base({ markupPercent: null, taxPercent: null, transportPercent: null }));
    expect(r).toEqual({ percents: { markup: 30, tax: 0, transport: 0 }, derived: true });
  });

  it('never derives a negative markup from a loss-making price', () => {
    const r = percentsOf(
      base({ sellingPrice: '8.0000', markupPercent: null, taxPercent: null, transportPercent: null }),
    );
    expect(r.percents.markup).toBe(0);
  });

  it('prices a new buying price with the same formula as the Add product form', () => {
    const p = { markup: 20, tax: 5, transport: 5 };
    expect(totalPercent(p)).toBe(30);
    expect(sellingFor(11, p)).toBeCloseTo(14.3, 10);
  });

  it('uses the stored carton price, else piece cost × pieces per carton', () => {
    expect(cartonCostOf(base())).toBe(120);
    expect(cartonCostOf(base({ cartonPrice: null }))).toBe(120);
    expect(cartonCostOf(base({ piecesPerCarton: null }))).toBeNull();
  });

  it('adds cartons and loose pieces, ignoring blanks', () => {
    expect(piecesFrom('2', '3', 12)).toBe(27);
    expect(piecesFrom('', '5', 12)).toBe(5);
    expect(piecesFrom('2', '', null)).toBe(0); // no cartons on a piece-only product
    expect(piecesFrom('-1', 'x', 12)).toBe(0);
  });
});
