import type { PendingSale } from '../store/offline.store';
import type { ReceiptItem } from './receipt';

/**
 * Receipt lines for sales still waiting in the offline queue, so a receipt can
 * be reprinted before it syncs. Built from what the queue stores:
 * - a mini's sale prints the FC price they actually charged (`salePriceFc`);
 *   anyone else's is the USD price × the exchange rate, as every reprint;
 * - a whole-carton sale prints as cartons at the carton price;
 * - sales rejected offline are left out.
 */
export function pendingReceiptItems(
  sales: readonly PendingSale[],
  rate: number,
  ppcFor: (productName: string) => number | null,
): ReceiptItem[] {
  return sales
    .filter((s) => !s.rejectedOffline)
    .map((s) => {
      const name = s.variantLabel ? `${s.productName} · ${s.variantLabel}` : s.productName;
      if (s.carton && s.carton.cartonQty > 0) {
        const cartons = s.carton.cartonQty;
        const ppc = Math.max(1, Math.round(s.qtySold / cartons));
        // salePriceFc is per CARTON on a carton sale.
        const cartonFc = s.salePriceFc ? parseFloat(s.salePriceFc) : parseFloat(s.carton.cartonPrice) * rate;
        // originalUnitPrice is the carton price before a discount, USD.
        const cartonBeforeFc = s.originalUnitPrice ? parseFloat(s.originalUnitPrice) * rate : 0;
        const discountFc = cartonBeforeFc > cartonFc ? (cartonBeforeFc - cartonFc) * cartons : 0;
        return {
          ...(discountFc > 0 ? { discountFc } : {}),
          productName: name,
          qty: s.qtySold,
          unitPriceFc: cartonFc / ppc,
          totalFc: cartonFc * cartons,
          cartons,
          extraPieces: 0,
          piecesPerCarton: ppc,
          cartonPriceFc: cartonFc,
        };
      }
      const unitFc = s.salePriceFc ? parseFloat(s.salePriceFc) : parseFloat(s.salePrice) * rate;
      // originalUnitPrice is the piece price before a discount, USD.
      const beforeFc = s.originalUnitPrice ? parseFloat(s.originalUnitPrice) * rate : 0;
      const discountFc = beforeFc > unitFc ? (beforeFc - unitFc) * s.qtySold : 0;
      return {
        ...(discountFc > 0 ? { discountFc } : {}),
        productName: name,
        qty: s.qtySold,
        unitPriceFc: unitFc,
        totalFc: unitFc * s.qtySold,
        piecesPerCarton: s.variantLabel ? null : ppcFor(s.productName),
      };
    });
}
