jest.mock('expo-print', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('../store/printer.store', () => ({ usePrinterStore: { getState: () => ({}) } }));
jest.mock('../lib/bluetooth-printer', () => ({}));
jest.mock('../lib/builtin-printer', () => ({}));

import { buildHtml } from '../lib/receipt';

const text = (html: string): string =>
  html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/[   ]/g, ' ').replace(/\s+/g, ' ');

it('a discounted whole carton of a sized product: one carton line, then the discount', () => {
  // As SellSizedProductModal hands it over: 2 cartons of 40 pcs, 90 000 FC a carton, 10% off.
  const carton = 90000;
  const discounted = 81000;
  const html = buildHtml({
    items: [
      {
        productName: 'casserole',
        qty: 80,
        unitPriceFc: discounted / 40,
        totalFc: discounted * 2,
        cartons: 2,
        extraPieces: 0,
        piecesPerCarton: 40,
        cartonPriceFc: discounted,
        discountFc: (carton - discounted) * 2,
      },
    ],
    grandTotalFc: discounted * 2,
    markupPct: 0,
    date: 'today',
  });
  const out = text(html);
  expect(out).toContain('2 ctn × 90 000 FC');
  expect(out).toContain('Subtotal 180 000 FC');
  expect(out).toContain('Discount − 18 000 FC');
  expect(out).toContain('TOTAL 162 000 FC');
  expect(out).not.toMatch(/pcs ×/);
});
