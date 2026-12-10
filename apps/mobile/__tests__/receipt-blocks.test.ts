// receipt.ts pulls in device-only modules (printing, sharing, Bluetooth); the
// block helpers under test don't need them.
jest.mock('expo-print', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('../store/printer.store', () => ({ usePrinterStore: { getState: () => ({}) } }));
jest.mock('../lib/bluetooth-printer', () => ({}));
jest.mock('../lib/builtin-printer', () => ({}));

import { itemBlock, productBlock } from '../lib/receipt';

const fc = (s: string): string => s.replace(/[   ]/g, ' ');

describe('receipt product blocks', () => {
  it('prints cartons + pieces, carton price and piece price, numbered', () => {
    const b = itemBlock(
      { productName: 'Jus ice 180ml', qty: 114, unitPriceFc: 336, totalFc: 38304, piecesPerCarton: 28 },
      0,
    );
    expect(b.title).toBe('1. Jus ice 180ml');
    expect(fc(b.total)).toBe('38 304 FC');
    expect(b.details[0]).toBe('4 ctn + 2 pcs (114 pcs)');
    expect(fc(b.details[1])).toBe('Carton (28 pcs): 9 408 FC');
    expect(fc(b.details[2])).toBe('Pièce: 336 FC');
  });

  it('uses the cartons the sale recorded when given', () => {
    const b = itemBlock(
      { productName: 'Sugar', qty: 30, unitPriceFc: 100, totalFc: 3000, piecesPerCarton: 12, cartons: 2, extraPieces: 6 },
      2,
    );
    expect(b.title).toBe('3. Sugar');
    expect(b.details[0]).toBe('2 ctn + 6 pcs (30 pcs)');
  });

  it('shows pieces and piece price only without a carton size', () => {
    const b = itemBlock({ productName: 'Loose', qty: 7, unitPriceFc: 50, totalFc: 350, piecesPerCarton: null }, 0);
    expect(b.details).toEqual(['7 pcs', expect.stringContaining('Pièce:')]);
  });

  it('a whole number of cartons drops the "+ 0 pcs"', () => {
    const b = productBlock({ name: 'Box', qty: 24, piecesPerCarton: 12, unitPriceFc: 10, totalFc: 240 }, 0);
    expect(b.details[0]).toBe('2 ctn (24 pcs)');
  });

  it('returned goods print quantity only, no prices or total', () => {
    const b = productBlock({ name: 'Returned', qty: 5 }, 0);
    expect(b.total).toBe('');
    expect(b.details).toEqual(['5 pcs']);
  });
});
