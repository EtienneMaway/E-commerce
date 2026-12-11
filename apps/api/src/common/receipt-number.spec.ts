import { generateReceiptNumber, RECEIPT_ALPHABET } from './receipt-number';

describe('generateReceiptNumber', () => {
  it('is two groups of four easy-to-read characters', () => {
    const n = generateReceiptNumber();
    expect(n).toMatch(new RegExp(`^[${RECEIPT_ALPHABET}]{4}-[${RECEIPT_ALPHABET}]{4}$`));
  });

  it('does not repeat across many checkouts', () => {
    const seen = new Set(Array.from({ length: 5000 }, generateReceiptNumber));
    expect(seen.size).toBe(5000);
  });
});
