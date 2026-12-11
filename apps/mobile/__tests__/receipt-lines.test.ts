import { saleRowsToReceiptLines } from '../lib/receipt-lines';

const ppc = {
  product: (n: string) => (n === 'jus' ? 28 : null),
  size: (_n: string, label: string) => ({ small: 12, large: 8 })[label as 'small' | 'large'] ?? null,
};

describe('reprint lines from stored sales', () => {
  it('a multi-size carton sale prints as ONE carton line, with its discount', () => {
    // 2 cartons: 24 small + 16 large; carton price 45 before a 10% discount → paid 81 total.
    const rows = [
      { productName: 'casserole', variantLabel: 'small', qtySold: 24, salePrice: '1.8', originalUnitPrice: '45', cartonSaleId: 'c1' },
      { productName: 'casserole', variantLabel: 'large', qtySold: 16, salePrice: '2.4', originalUnitPrice: '45', cartonSaleId: 'c1' },
    ];
    const [line, ...rest] = saleRowsToReceiptLines(rows, 1, ppc);
    expect(rest).toHaveLength(0);
    expect(line).toMatchObject({ productName: 'casserole', cartons: 2, piecesPerCarton: 20, qty: 40 });
    expect(line.totalFc).toBeCloseTo(81.6); // 24×1.8 + 16×2.4
    expect(line.discountFc).toBeCloseTo(8.4); // 2 × 45 − 81.6
  });

  it('a discounted single product carries what it saved', () => {
    const [line] = saleRowsToReceiptLines(
      [{ productName: 'jus', qtySold: 10, salePrice: '0.95', originalUnitPrice: '1' }],
      2000,
      ppc,
    );
    expect(line).toMatchObject({ qty: 10, unitPriceFc: 1900, totalFc: 19000, piecesPerCarton: 28 });
    expect(line.discountFc).toBeCloseTo(1000);
  });

  it('no discount, no discount field; a size sold alone keeps its name', () => {
    const [line] = saleRowsToReceiptLines([{ productName: 'casserole', variantLabel: 'small', qtySold: 3, salePrice: '2' }], 1, ppc);
    expect(line.productName).toBe('casserole · small');
    expect(line.discountFc).toBeUndefined();
  });

  it('carton size unknown → lists the sizes rather than guessing', () => {
    const lines = saleRowsToReceiptLines(
      [{ productName: 'x', variantLabel: 'odd', qtySold: 5, salePrice: '1', cartonSaleId: 'c2' }],
      1,
      ppc,
    );
    expect(lines[0].productName).toBe('x · odd');
  });
});
