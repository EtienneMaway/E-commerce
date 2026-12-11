import { randomInt } from 'crypto';

/**
 * Receipt number printed on every sale receipt and shared by every sale row of
 * one checkout, e.g. "R7K2-9QXA". Random, so two phones checking out at the
 * same instant don't collide (the old 6-character time-based ids could).
 * No 0/O, 1/I/L — easy to read back over the phone. The mobile app makes the
 * same shape (`generateReceiptId` in apps/mobile/lib/receipt.ts); older ids
 * keep whatever shape they were printed with.
 */
export const RECEIPT_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const RECEIPT_GROUP_LENGTH = 4;

export function generateReceiptNumber(): string {
  const group = (): string =>
    Array.from({ length: RECEIPT_GROUP_LENGTH }, () => RECEIPT_ALPHABET[randomInt(RECEIPT_ALPHABET.length)]).join('');
  return `${group()}-${group()}`;
}
