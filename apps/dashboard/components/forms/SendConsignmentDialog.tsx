'use client';

import { useState, useCallback, useEffect, useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { consignmentsApi, currencyApi, inventoryApi, quantityDiscountsApi } from '../../lib/api';
import { useAuthStore } from '../../store/auth.store';
import { givePercent } from '../../lib/give-discount';
import { LoosePiecesPopup } from './LoosePiecesPopup';
import { QK } from '../../lib/query-keys';
import { getErrorMessage } from '../../lib/utils';
import { UserSearchInput } from '../ui/UserSearchInput';
import { useToast } from '../ui/Toast';
import { useT } from '../../lib/i18n';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Switch';

type EntryCurrency = 'USD' | 'FC';

interface UserOption {
  id: string;
  username: string;
}

interface ProductVariant {
  variantId: string;
  label: string;
  unitCost: string;
  sellingPrice: string;
  piecesPerCarton: number;
  available: number;
}

interface ProductSummary {
  productName: string;
  latestUnitCost: string;
  latestSellingPrice: string;
  latestCartonPrice: string | null;
  piecesPerCarton: number | null;
  totalAvailable: number;
  kind?: 'simple' | 'group';
  groupId?: string;
  cartonSellingPrice?: string | null;
  variants?: ProductVariant[];
}

/** A pickable option — a simple product, or a whole sized-product carton (group). */
interface PickOption {
  key: string;
  productName: string;
  variantId: string | null;
  label: string;
  unitCost: string;
  sellingPrice: string;
  piecesPerCarton: number | null;
  available: number;
  // Whole-carton (group) options:
  isGroup?: boolean;
  groupId?: string;
  cartonSellingPrice?: string | null;
  groupVariants?: ProductVariant[];
}

/** An optional person going out with the goods — recorded, not an app user. */
interface TeamRow {
  name: string;
  phone: string;
}

interface ItemRow {
  productName: string;
  variantId: string | null;
  variantLabel: string | null;
  quantity: string;
  extraPieces: string;
  showExtraPieces: boolean;
  agreedUnitPrice: string;
  cartonPrice: string;
  priceMode: 'manual' | 'pct';
  unitCost: string;
  markupPct: number;
  piecesPerCarton: number | null;
  // Set when giving a whole carton of a sized product. `cartonPrice` holds the
  // per-carton price the mini owes; `quantity` holds the number of cartons.
  groupId: string | null;
  groupVariants: ProductVariant[] | null;
  /**
   * The price this row starts at, USD — per piece, or per carton for a
   * whole-carton row: the last price given to this recipient, else the selling
   * price. Applied as-is unless "Change price" is on.
   */
  baseUsd: string | null;
  /** True when baseUsd came from a previous give to this recipient. */
  remembered: boolean;
  changePrice: boolean;
  /** Whole-carton row: extra loose pieces per size (by variantId), on top of the cartons. */
  loose: Record<string, number>;
}

/** Full cartons assemblable from a group's per-size stock. */
function cartonsAvailableOf(variants: ProductVariant[]): number {
  const gating = variants.filter((v) => v.piecesPerCarton > 0);
  if (gating.length === 0) return 0;
  return Math.min(...gating.map((v) => Math.floor(v.available / v.piecesPerCarton)));
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** When set, the recipient is locked to this user (e.g. giving to a mini employee) and the search box is hidden. */
  fixedDebtor?: { id: string; username: string };
  /** Optional heading + submit label override (e.g. "Entrust products" for the mini-employee flow). */
  heading?: string;
  submitLabel?: string;
}

const EMPTY_ITEM: ItemRow = {
  productName: '',
  variantId: null,
  variantLabel: null,
  quantity: '',
  extraPieces: '',
  showExtraPieces: false,
  agreedUnitPrice: '',
  cartonPrice: '',
  priceMode: 'manual',
  unitCost: '',
  markupPct: 25,
  piecesPerCarton: null,
  groupId: null,
  groupVariants: null,
  baseUsd: null,
  remembered: false,
  changePrice: false,
  loose: {},
};

/** Compute total pieces from cartons + optional extra loose pieces */
function getTotalPieces(cartonQty: number, ppc: number | null, extraPieces: string): number {
  const extra = parseInt(extraPieces, 10) || 0;
  if (ppc && !isNaN(cartonQty)) return cartonQty * ppc + extra;
  return cartonQty;
}

export function SendConsignmentDialog({ open, onClose, fixedDebtor, heading, submitLabel }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [debtor, setDebtor] = useState<UserOption | null>(fixedDebtor ?? null);
  const [note, setNote] = useState('');
  const [items, setItems] = useState<ItemRow[]>([{ ...EMPTY_ITEM }]);
  const [team, setTeam] = useState<TeamRow[]>([]);
  const [error, setError] = useState('');
  const [focusedItemIndex, setFocusedItemIndex] = useState<number | null>(null);
  const [entryCurrency, setEntryCurrency] = useState<EntryCurrency>('USD');

  const { data: products } = useQuery({
    queryKey: QK.inventoryProducts,
    queryFn: inventoryApi.listProducts,
    staleTime: 60_000,
    enabled: open,
  });

  // Last prices given to this recipient (mini or debtor) — each product row
  // starts there instead of at the selling price.
  const { data: lastPrices } = useQuery({
    queryKey: QK.consignmentLastPrices(debtor?.id ?? ''),
    queryFn: () => consignmentsApi.lastPrices(debtor!.id),
    enabled: open && !!debtor,
    staleTime: 30_000,
  });
  const lastPriceOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of lastPrices ?? []) m.set(`${r.productName}|${r.variantId ?? ''}`, r.agreedUnitPrice);
    return m;
  }, [lastPrices]);

  /**
   * USD starting price for a product given to this recipient: their last price,
   * else the selling price (first give). Whole-carton rows: the carton price,
   * rebuilt from each size's last price × its pieces per carton.
   */
  const startPriceOf = useCallback(
    (p: { productName: string; sellingPrice: string; isGroup?: boolean; groupVariants?: ProductVariant[] | null; cartonSellingPrice?: string | null }): { usd: string; remembered: boolean } => {
      if (p.isGroup) {
        const sizes = (p.groupVariants ?? []).filter((v) => v.piecesPerCarton > 0);
        const last = sizes.map((v) => lastPriceOf.get(`${p.productName}|${v.variantId}`));
        if (sizes.length > 0 && last.every((x) => x !== undefined)) {
          const carton = sizes.reduce((sum, v, k) => sum + parseFloat(last[k]!) * v.piecesPerCarton, 0);
          return { usd: carton.toFixed(4), remembered: true };
        }
        const combined = (p.groupVariants ?? []).reduce((sum, v) => sum + parseFloat(v.sellingPrice) * v.piecesPerCarton, 0);
        const usd = p.cartonSellingPrice && parseFloat(p.cartonSellingPrice) > 0 ? p.cartonSellingPrice : combined.toFixed(4);
        return { usd, remembered: false };
      }
      const last = lastPriceOf.get(`${p.productName}|`);
      return last !== undefined ? { usd: last, remembered: true } : { usd: p.sellingPrice, remembered: false };
    },
    [lastPriceOf],
  );

  const { data: rateData } = useQuery({
    queryKey: QK.exchangeRate,
    queryFn: currencyApi.getRate,
    staleTime: 5 * 60_000,
    retry: false,
    enabled: open,
  });

  // Outgoing prices use the System Selling Rate (usdToFcRate) so that FC values
  // typed here render back identically through useFormatCurrency later.
  const systemRate = rateData?.usdToFcRate ? parseFloat(rateData.usdToFcRate) : null;
  const isFC = entryCurrency === 'FC';
  const canUseFC = systemRate !== null && systemRate > 0;

  const toUsd = useCallback(
    (value: string): string => {
      if (!value) return value;
      const n = parseFloat(value);
      if (isNaN(n) || n <= 0) return value;
      // Always emit a 4-decimal string: the API's @IsDecimal({ decimal_digits:
      // '1,4' }) rejects whole numbers like "32" (zero decimal digits).
      const usd = isFC && systemRate ? n / systemRate : n;
      return usd.toFixed(4);
    },
    [isFC, systemRate],
  );

  const fromUsd = useCallback(
    (usdValue: string): string => {
      if (!usdValue) return usdValue;
      if (!isFC || !systemRate) return usdValue;
      const n = parseFloat(usdValue);
      if (isNaN(n) || n <= 0) return usdValue;
      return (n * systemRate).toFixed(4);
    },
    [isFC, systemRate],
  );

  const fmtPrice = useCallback(
    (value: string | number) => {
      const n = typeof value === 'string' ? parseFloat(value) : value;
      if (isNaN(n)) return isFC ? '0.0000 FC' : '$0.0000';
      // Truncate to 4dp (don't round) so the displayed figure never overstates the stored amount.
      const truncated = Math.trunc(n * 10000) / 10000;
      if (isFC) return new Intl.NumberFormat('fr-CD', { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(truncated) + ' FC';
      return '$' + new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 4 }).format(truncated);
    },
    [isFC],
  );

  const switchCurrency = (next: EntryCurrency) => {
    if (next === entryCurrency) return;
    if (next === 'FC' && !canUseFC) return;
    if (!systemRate) {
      setEntryCurrency(next);
      return;
    }
    const factor = next === 'FC' ? systemRate : 1 / systemRate;
    setItems((prev) =>
      prev.map((row) => {
        const convert = (s: string) => {
          if (!s) return s;
          const n = parseFloat(s);
          if (isNaN(n) || n <= 0) return s;
          return (n * factor).toFixed(4);
        };
        return {
          ...row,
          agreedUnitPrice: convert(row.agreedUnitPrice),
          cartonPrice: convert(row.cartonPrice),
          unitCost: convert(row.unitCost),
        };
      }),
    );
    setEntryCurrency(next);
  };

  // Sized products are offered as a single "whole carton" option (all sizes
  // together); simple products stay a single option.
  const getFilteredProducts = (query: string): PickOption[] => {
    const q = query.toLowerCase().trim();
    const out: PickOption[] = [];
    for (const p of (products as ProductSummary[] | undefined) ?? []) {
      if (!p.productName.includes(q)) continue;
      if (p.kind === 'group' && p.variants?.length && p.groupId) {
        // A sized product is given as a WHOLE carton (all sizes together).
        out.push({
          key: 'g:' + p.groupId,
          productName: p.productName,
          variantId: null,
          label: p.productName,
          unitCost: p.latestUnitCost,
          sellingPrice: p.latestSellingPrice,
          piecesPerCarton: null,
          available: cartonsAvailableOf(p.variants),
          isGroup: true,
          groupId: p.groupId,
          cartonSellingPrice: p.cartonSellingPrice ?? null,
          groupVariants: p.variants,
        });
      } else {
        out.push({
          key: p.productName,
          productName: p.productName,
          variantId: null,
          label: p.productName,
          unitCost: p.latestUnitCost,
          sellingPrice: p.latestSellingPrice,
          piecesPerCarton: p.piecesPerCarton,
          available: p.totalAvailable,
        });
      }
    }
    return out;
  };

  const deriveCartonPrice = (unitPrice: string, ppc: number | null): string => {
    const up = parseFloat(unitPrice);
    return !isNaN(up) && up > 0 && ppc ? (up * ppc).toFixed(4) : '';
  };

  const selectProduct = (i: number, p: PickOption) => {
    setItems((prev) =>
      prev.map((row, idx) => {
        if (idx !== i) return row;
        // Whole-carton (sized) product: give all sizes together. cartonPrice
        // holds the per-carton price the mini owes (default = the group's carton
        // price, else the combined size value).
        const start = startPriceOf(p);
        if (p.isGroup) {
          return {
            ...row,
            productName: p.productName,
            variantId: null,
            variantLabel: null,
            groupId: p.groupId ?? null,
            groupVariants: p.groupVariants ?? null,
            loose: {},
            quantity: '',
            cartonPrice: fromUsd(start.usd),
            agreedUnitPrice: '',
            unitCost: '',
            piecesPerCarton: null,
            priceMode: 'manual',
            baseUsd: start.usd,
            remembered: start.remembered,
            changePrice: false,
          };
        }
        // Backend values are USD; convert to active currency for editing.
        // Starts at the last price given to this recipient (else the selling
        // price); "Change price" opens the manual / % editors.
        const unitCost = fromUsd(p.unitCost);
        const agreedUnitPrice = fromUsd(start.usd);
        const ppc = p.piecesPerCarton;
        const cartonPrice = deriveCartonPrice(agreedUnitPrice, ppc);
        return {
          ...row,
          productName: p.productName,
          variantId: p.variantId,
          variantLabel: p.variantId ? p.label : null,
          groupId: null,
          groupVariants: null,
          unitCost,
          agreedUnitPrice,
          cartonPrice,
          piecesPerCarton: ppc,
          priceMode: 'manual',
          baseUsd: start.usd,
          remembered: start.remembered,
          changePrice: false,
        };
      })
    );
    setFocusedItemIndex(null);
  };

  /** Back to the starting price (switching "Change price" off). */
  const applyBase = (row: ItemRow, baseUsd: string): ItemRow =>
    row.groupId
      ? { ...row, cartonPrice: fromUsd(baseUsd) }
      : {
          ...row,
          priceMode: 'manual',
          agreedUnitPrice: fromUsd(baseUsd),
          cartonPrice: deriveCartonPrice(fromUsd(baseUsd), row.piecesPerCarton),
        };

  const toggleChangePrice = (i: number) =>
    setItems((prev) =>
      prev.map((row, idx) => {
        if (idx !== i) return row;
        if (!row.changePrice) return { ...row, changePrice: true };
        const back = row.baseUsd ? applyBase(row, row.baseUsd) : row;
        return { ...back, changePrice: false };
      }),
    );

  // The recipient's last prices arrive after products may already be picked
  // (or the recipient changes): re-start untouched rows from them.
  useEffect(() => {
    setItems((prev) =>
      prev.map((row) => {
        if (row.changePrice || !row.baseUsd) return row;
        const summary = (products as ProductSummary[] | undefined)?.find((p) => p.productName === row.productName);
        if (!summary) return row;
        const start = startPriceOf({
          productName: summary.productName,
          sellingPrice: summary.latestSellingPrice,
          isGroup: !!row.groupId,
          groupVariants: row.groupVariants,
          cartonSellingPrice: summary.cartonSellingPrice ?? null,
        });
        if (start.usd === row.baseUsd && start.remembered === row.remembered) return row;
        return { ...applyBase(row, start.usd), baseUsd: start.usd, remembered: start.remembered };
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-run only when the recipient's prices change
  }, [lastPriceOf]);

  const setGroupCartonPrice = (i: number) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setItems((prev) => prev.map((row, idx) => (idx === i ? { ...row, cartonPrice: e.target.value } : row)));

  const setProductName = (i: number, value: string) => {
    setItems((prev) =>
      prev.map((row, idx) =>
        idx === i
          ? { ...row, productName: value, variantId: null, variantLabel: null, groupId: null, groupVariants: null, loose: {} }
          : row,
      )
    );
  };

  const setQuantity = (i: number) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setItems((prev) => prev.map((row, idx) => (idx === i ? { ...row, quantity: e.target.value } : row)));

  const setExtraPieces = (i: number) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setItems((prev) => prev.map((row, idx) => (idx === i ? { ...row, extraPieces: e.target.value } : row)));

  const toggleExtraPieces = (i: number) =>
    setItems((prev) => prev.map((row, idx) => (idx === i ? { ...row, showExtraPieces: !row.showExtraPieces, extraPieces: row.showExtraPieces ? '' : row.extraPieces } : row)));

  const handleUnitPriceChange = (i: number) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setItems((prev) =>
      prev.map((row, idx) => {
        if (idx !== i) return row;
        return { ...row, agreedUnitPrice: value, cartonPrice: deriveCartonPrice(value, row.piecesPerCarton) };
      })
    );
  };

  const handleCartonPriceChange = (i: number) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setItems((prev) =>
      prev.map((row, idx) => {
        if (idx !== i || !row.piecesPerCarton) return row;
        const cp = parseFloat(value);
        const agreedUnitPrice = !isNaN(cp) ? (cp / row.piecesPerCarton).toFixed(4) : row.agreedUnitPrice;
        return { ...row, cartonPrice: value, agreedUnitPrice };
      })
    );
  };

  const handleUnitCostChange = (i: number, value: string) => {
    setItems((prev) =>
      prev.map((row, idx) => {
        if (idx !== i) return row;
        const cost = parseFloat(value);
        const agreedUnitPrice =
          row.priceMode === 'pct' && !isNaN(cost) && cost > 0
            ? (cost * (1 + row.markupPct / 100)).toFixed(4)
            : row.agreedUnitPrice;
        return { ...row, unitCost: value, agreedUnitPrice, cartonPrice: deriveCartonPrice(agreedUnitPrice, row.piecesPerCarton) };
      })
    );
  };

  const setMode = (i: number, mode: 'manual' | 'pct') =>
    setItems((prev) =>
      prev.map((row, idx) => {
        if (idx !== i) return row;
        const cost = parseFloat(row.unitCost);
        const agreedUnitPrice =
          mode === 'pct' && !isNaN(cost) && cost > 0
            ? (cost * (1 + row.markupPct / 100)).toFixed(4)
            : row.agreedUnitPrice;
        return { ...row, priceMode: mode, agreedUnitPrice, cartonPrice: deriveCartonPrice(agreedUnitPrice, row.piecesPerCarton) };
      })
    );

  const handleMarkupChange = (i: number, pct: number) =>
    setItems((prev) =>
      prev.map((row, idx) => {
        if (idx !== i) return row;
        const cost = parseFloat(row.unitCost);
        const agreedUnitPrice =
          !isNaN(cost) && cost > 0
            ? (cost * (1 + pct / 100)).toFixed(4)
            : row.agreedUnitPrice;
        return { ...row, markupPct: pct, agreedUnitPrice, cartonPrice: deriveCartonPrice(agreedUnitPrice, row.piecesPerCarton) };
      })
    );

  const addTeamMember = () => setTeam((prev) => [...prev, { name: '', phone: '' }]);

  const setTeamField = (i: number, field: keyof TeamRow) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setTeam((prev) => prev.map((m, idx) => (idx === i ? { ...m, [field]: e.target.value } : m)));

  const removeTeamMember = (i: number) => setTeam((prev) => prev.filter((_, idx) => idx !== i));

  // The owner's quantity discount (½ dozen / dozen / carton tiers from Settings).
  const isOwner = !useAuthStore((st) => st.user?.activeEmployment);
  const { data: discountTiers } = useQuery({
    queryKey: QK.quantityDiscounts,
    queryFn: quantityDiscountsApi.get,
    enabled: open && isOwner,
    staleTime: 60_000,
  });
  const [applyDiscount, setApplyDiscount] = useState(false);
  const discountOn = isOwner && applyDiscount && !!discountTiers?.enabled;

  const addItem = () => setItems((prev) => [...prev, { ...EMPTY_ITEM }]);

  const removeItem = (i: number) =>
    setItems((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev));

  const mutation = useMutation({
    mutationFn: () =>
      consignmentsApi.create({
        debtorUserId: debtor!.id,
        ...(discountOn ? { applyQuantityDiscount: true } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        // Optional and free-form: rows left blank are simply not sent.
        ...(() => {
          const members = team
            .map((m) => ({ name: m.name.trim(), phone: m.phone.trim() }))
            .filter((m) => m.name.length > 0)
            .map((m) => (m.phone ? m : { name: m.name }));
          return members.length > 0 ? { teamMembers: members } : {};
        })(),
        // A whole-carton (group) row expands to one item per size: quantity =
        // cartons × the size's pieces-per-carton, and the per-carton price the
        // mini owes is split across the sizes by their selling-price share.
        items: items.flatMap((it) => {
          if (it.groupId && it.groupVariants) {
            const cartonUsd = parseFloat(toUsd(it.cartonPrice)) || 0;
            const totalStd = it.groupVariants.reduce(
              (s, v) => s + parseFloat(v.sellingPrice) * v.piecesPerCarton,
              0,
            );
            // Each size: the pieces in the cartons + its loose pieces, at the
            // size's per-piece share of the carton price.
            return it.groupVariants
              .map((v) => ({
                productName: it.productName.trim(),
                variantId: v.variantId,
                quantity: sizeQty(it, v),
                agreedUnitPrice: (totalStd > 0
                  ? (cartonUsd * parseFloat(v.sellingPrice)) / totalStd
                  : parseFloat(v.sellingPrice)
                ).toFixed(4),
              }))
              .filter((line) => line.quantity > 0);
          }
          return [
            {
              productName: it.productName.trim(),
              quantity: getTotalPieces(Number(it.quantity), it.piecesPerCarton, it.extraPieces),
              agreedUnitPrice: toUsd(it.agreedUnitPrice),
              ...(it.variantId ? { variantId: it.variantId } : {}),
            },
          ];
        }),
      }),
    onSuccess: () => {
      const sentTo = debtor?.username ?? '';
      const lineCount = items.length;

      // Invalidate everything this write touches. Previously only
      // consignmentsOutgoing was refreshed — so on the employee page, where the
      // mini-oversight panel reads miniActivity, NOTHING on screen changed after
      // a successful send. Combined with the silent close below, that made it
      // look like the action had failed, and the natural response was to send
      // the same goods again.
      qc.invalidateQueries({ queryKey: QK.consignmentsOutgoing });
      qc.invalidateQueries({ queryKey: QK.consignmentsIncoming });
      qc.invalidateQueries({ queryKey: ['mini-settlements'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      // Giving takes the goods off the shelf now (escrow), so every stock view is stale.
      qc.invalidateQueries({ queryKey: ['inventory'] });

      setDebtor(fixedDebtor ?? null);
      setNote('');
      setItems([{ ...EMPTY_ITEM }]);
      setTeam([]);
      setError('');
      setEntryCurrency('USD');
      onClose();

      // Explicit confirmation. Stock does NOT move yet — it leaves your books
      // only when the recipient confirms — so say that, otherwise "sent" reads
      // as "already handed over".
      toast({
        variant: 'success',
        title: t.consignments.sentToastTitle(sentTo),
        description: t.consignments.sentToastBody(lineCount),
      });
    },
    onError: (err) => {
      const message = getErrorMessage(err);
      setError(message);
      // Also toast it: the dialog scrolls, and on a long item list the inline
      // error can sit off-screen where it is never seen.
      toast({ variant: 'error', title: t.consignments.sentErrorTitle, description: message });
    },
  });

  // ── Whole-carton rows: cartons + loose pieces per size ──────────────────
  const [looseFor, setLooseFor] = useState<number | null>(null);
  /** Pieces of one size on a carton row: cartons × its carton count + its loose pieces. */
  const sizeQty = (it: ItemRow, v: ProductVariant): number =>
    (parseInt(it.quantity, 10) || 0) * v.piecesPerCarton + (it.loose[v.variantId] ?? 0);
  const looseTotal = (it: ItemRow): number => Object.values(it.loose).reduce((n, q) => n + q, 0);
  /** A size's price per piece on a carton row (entry currency): its share of the carton price. */
  const piecePriceOf = (it: ItemRow, v: ProductVariant): number => {
    const gv = it.groupVariants ?? [];
    const totalStd = gv.reduce((s2, x) => s2 + parseFloat(x.sellingPrice) * x.piecesPerCarton, 0);
    return totalStd > 0
      ? ((parseFloat(it.cartonPrice) || 0) * parseFloat(v.sellingPrice)) / totalStd
      : parseFloat(fromUsd(v.sellingPrice)) || 0;
  };
  /** No size asks for more than its stock. */
  const groupStockOk = (it: ItemRow): boolean => (it.groupVariants ?? []).every((v) => sizeQty(it, v) <= v.available);

  const updateLoose = (i: number, loose: Record<string, number>): void =>
    setItems((prev) => prev.map((row, idx) => (idx === i ? { ...row, loose } : row)));

  const isBelowCost = (it: ItemRow): boolean => {
    const cost = parseFloat(it.unitCost);
    const sell = parseFloat(it.agreedUnitPrice);
    return !isNaN(cost) && cost > 0 && !isNaN(sell) && sell > 0 && sell <= cost;
  };

  const hasBelowCost = items.some(isBelowCost);

  const hasInvalidExtraPieces = items.some((it) => {
    const extra = parseInt(it.extraPieces, 10) || 0;
    return it.piecesPerCarton && extra >= it.piecesPerCarton;
  });

  const canSubmit =
    debtor &&
    items.length > 0 &&
    !hasBelowCost &&
    !hasInvalidExtraPieces &&
    (!isFC || canUseFC) &&
    items.every((it) => {
      if (it.groupId) {
        const cartons = parseInt(it.quantity, 10) || 0;
        return (
          !!it.productName.trim() &&
          (cartons > 0 || looseTotal(it) > 0) &&
          parseFloat(it.cartonPrice) > 0 &&
          groupStockOk(it)
        );
      }
      const totalPcs = getTotalPieces(parseInt(it.quantity, 10), it.piecesPerCarton, it.extraPieces);
      return it.productName.trim() &&
        totalPcs > 0 &&
        it.agreedUnitPrice &&
        parseFloat(it.agreedUnitPrice) > 0;
    });

  // Grand-total helpers that treat a whole-carton (group) row and a simple row
  // uniformly (values in the active entry currency).
  const rowPieces = (it: ItemRow): number => {
    if (it.groupId && it.groupVariants) {
      return it.groupVariants.reduce((s, v) => s + sizeQty(it, v), 0);
    }
    return getTotalPieces(parseInt(it.quantity, 10), it.piecesPerCarton, it.extraPieces);
  };
  const rowTotal = (it: ItemRow): number => {
    if (it.groupId && it.groupVariants) {
      // = cartons × carton price, plus each loose piece at its size's share.
      return it.groupVariants.reduce((s, v) => s + sizeQty(it, v) * piecePriceOf(it, v), 0);
    }
    const price = parseFloat(it.agreedUnitPrice) || 0;
    const pieces = getTotalPieces(parseInt(it.quantity, 10), it.piecesPerCarton, it.extraPieces);
    return price > 0 && pieces > 0 ? price * pieces : 0;
  };
  /** What the owner's quantity discount takes off this row (preview of the API's rule). */
  const rowDiscount = (it: ItemRow): number => {
    if (!discountOn) return 0;
    if (it.groupId && it.groupVariants) {
      // One line per size (cartons + loose), each at its own tier.
      return it.groupVariants.reduce((s, v) => {
        const q = sizeQty(it, v);
        return s + (q * piecePriceOf(it, v) * givePercent(q, v.piecesPerCarton, discountTiers)) / 100;
      }, 0);
    }
    const pieces = getTotalPieces(parseInt(it.quantity, 10), it.piecesPerCarton, it.extraPieces);
    return (rowTotal(it) * givePercent(pieces, it.piecesPerCarton, discountTiers)) / 100;
  };
  const rowHasValue = (it: ItemRow): boolean =>
    it.groupId
      ? (parseInt(it.quantity, 10) > 0 || looseTotal(it) > 0) && parseFloat(it.cartonPrice) > 0
      : parseFloat(it.agreedUnitPrice) > 0 && parseInt(it.quantity, 10) > 0;

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.4)' }}>
      <div className="w-full max-w-lg rounded-2xl p-6 shadow-xl overflow-y-auto" style={{ background: 'var(--card)', maxHeight: '90vh' }}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-bold" style={{ color: 'var(--foreground)' }}>{heading ?? t.sendConsignment.title}</h2>
          <Button variant="icon" onClick={onClose}>✕</Button>
        </div>

        <div className="space-y-4">
          {/* Currency toggle (global to the dialog) */}
          <div className="flex items-center gap-3">
            <span className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
              {t.sendConsignment.enterIn}
            </span>
            <div className="flex rounded-lg overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
              {(['USD', 'FC'] as const).map((c) => (
                <Button variant="pill" active={entryCurrency === c}
                  key={c}
                  type="button"
                  onClick={() => switchCurrency(c)}
                >
                  {c === 'USD' ? '$ USD' : 'FC'}
                </Button>
              ))}
            </div>
            {isFC && systemRate && (
              <span className="text-xs tabular-nums" style={{ color: 'var(--warning)' }}>
                1$ = {new Intl.NumberFormat('en-US').format(systemRate)} FC
              </span>
            )}
          </div>

          {!canUseFC && isFC && (
            <p className="text-xs" style={{ color: 'var(--warning)' }}>{t.sendConsignment.noSystemRate}</p>
          )}

          {fixedDebtor ? (
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--foreground)' }}>{t.sendConsignment.debtor}</label>
              <div className="px-3 py-2 rounded-lg text-sm" style={{ background: 'rgba(127,127,127,0.1)', color: 'var(--foreground)' }}>@{fixedDebtor.username}</div>
            </div>
          ) : (
            <UserSearchInput label={t.sendConsignment.debtor} value={debtor} onChange={setDebtor} placeholder={t.userSearch.placeholder} />
          )}

          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-medium" style={{ color: 'var(--muted)' }}>{t.sendConsignment.items}</label>
              <Button variant="link" type="button" onClick={addItem} className="text-xs">
                {t.sendConsignment.addItem}
              </Button>
            </div>
            <div className="space-y-3">
              {items.map((item, i) => {
                const suggestions = getFilteredProducts(item.productName);
                const showDrop = focusedItemIndex === i && item.productName.trim().length > 0 && suggestions.length > 0;
                const ppc = item.piecesPerCarton;
                const cartonQty = parseInt(item.quantity, 10);
                const extraPcs = parseInt(item.extraPieces, 10) || 0;
                const totalPieces = getTotalPieces(cartonQty, ppc, item.extraPieces);
                const extraPiecesInvalid = ppc && extraPcs >= ppc;
                const matchedProduct = (products as ProductSummary[] | undefined)?.find((p) => p.productName === item.productName);
                const stockInCartons = matchedProduct && ppc ? Math.floor(matchedProduct.totalAvailable / ppc) : null;
                return (
                  <div key={i} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
                    {/* Row 1: product autocomplete, qty, remove */}
                    <div className="flex gap-2 items-start mb-2">
                      <div style={{ flex: 2 }}>
                        <input
                          value={item.productName}
                          onChange={(e) => { setProductName(i, e.target.value); setFocusedItemIndex(i); }}
                          onFocus={() => setFocusedItemIndex(i)}
                          onBlur={() => setTimeout(() => setFocusedItemIndex(null), 150)}
                          placeholder={t.sendConsignment.productNamePlaceholder}
                          className="input w-full"
                        />
                        {showDrop && (
                          <div
                            className="rounded-xl border mt-1 overflow-hidden"
                            style={{ borderColor: 'var(--border)', background: 'var(--card)', maxHeight: '180px', overflowY: 'auto' }}
                          >
                            {suggestions.map((p) => {
                              const sPpc = p.piecesPerCarton;
                              const sCartons = sPpc ? Math.floor(p.available / sPpc) : null;
                              return (
                                <div
                                  key={p.key}
                                  onMouseDown={(e) => { e.preventDefault(); selectProduct(i, p); }}
                                  className="px-3 py-2 cursor-pointer border-b last:border-b-0"
                                  style={{ borderColor: 'var(--border)' }}
                                  onMouseEnter={(e) => (e.currentTarget.style.background = 'var(--surface)')}
                                  onMouseLeave={(e) => (e.currentTarget.style.background = 'var(--card)')}
                                >
                                  <div className="text-sm font-medium capitalize" style={{ color: 'var(--foreground)' }}>
                                    {p.label}
                                    {sPpc && (
                                      <span className="text-xs font-normal ml-1" style={{ color: 'var(--muted)' }}>
                                        ({sPpc} pcs/carton)
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex justify-between text-xs" style={{ color: 'var(--muted)' }}>
                                    <span>
                                      {fmtPrice(fromUsd(p.unitCost))} cost
                                      {sPpc ? <> · {fmtPrice(fromUsd((parseFloat(p.sellingPrice) * sPpc).toFixed(4)))}/carton</> : null}
                                    </span>
                                    <span>
                                      {p.isGroup
                                        ? <>{p.available} cartons</>
                                        : sCartons != null
                                        ? <>{sCartons} cartons ({p.available} pcs)</>
                                        : <>{p.available} {t.sendConsignment.inStock}</>
                                      }
                                    </span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        {item.variantLabel && (
                          <div className="text-xs mt-1 font-medium capitalize" style={{ color: 'var(--primary)' }}>
                            {item.variantLabel}
                          </div>
                        )}
                      </div>
                      <div style={{ flex: 1 }}>
                        <input
                          value={item.quantity}
                          onChange={setQuantity(i)}
                          placeholder={item.groupId || ppc ? 'Cartons' : t.sendConsignment.qtyPlaceholder}
                          type="number"
                          min={ppc && item.showExtraPieces ? '0' : '1'}
                          className="input w-full"
                        />
                        {item.groupId && item.groupVariants && (
                          <div className="mt-0.5">
                            <Button variant="link" type="button" onClick={() => setLooseFor(i)} className="text-xs">
                              {looseTotal(item) > 0 ? t.loosePieces.edit : `+ ${t.loosePieces.add.toLowerCase()}`}
                            </Button>
                          </div>
                        )}
                        {ppc && (
                          <div className="mt-0.5">
                            {!item.showExtraPieces ? (
                              <Button variant="link" type="button" onClick={() => toggleExtraPieces(i)} className="text-xs">
                                + loose pieces
                              </Button>
                            ) : (
                              <div className="flex items-center gap-1">
                                <span className="text-xs" style={{ color: 'var(--muted)' }}>+</span>
                                <input
                                  value={item.extraPieces}
                                  onChange={setExtraPieces(i)}
                                  placeholder="pcs"
                                  type="number"
                                  min="0"
                                  max={ppc - 1}
                                  className="input w-16 text-xs"
                                  style={{ padding: '2px 6px' }}
                                />
                                <span className="text-xs" style={{ color: 'var(--muted)' }}>pcs</span>
                                <Button variant="link" type="button" onClick={() => toggleExtraPieces(i)} tone="danger" className="ml-1 text-xs">✕</Button>
                              </div>
                            )}
                            {extraPiecesInvalid && (
                              <p className="text-xs mt-0.5" style={{ color: 'var(--danger)' }}>
                                Max {ppc - 1} loose pcs (a full carton is {ppc})
                              </p>
                            )}
                            {!isNaN(totalPieces) && totalPieces > 0 && (
                              <p className="text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                                = {totalPieces} pcs total
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                      {items.length > 1 && (
                        <Button variant="icon" size="sm" tone="danger"
                          type="button"
                          onClick={() => removeItem(i)}
                          className="flex-shrink-0"
                        >
                          ✕
                        </Button>
                      )}
                    </div>

                    {item.groupId && item.groupVariants ? (
                      (() => {
                        const gv = item.groupVariants;
                        const cAvail = cartonsAvailableOf(gv);
                        const cartons = parseInt(item.quantity, 10) || 0;
                        const cartonUsd = parseFloat(toUsd(item.cartonPrice)) || 0;
                        const totalStd = gv.reduce((s, v) => s + parseFloat(v.sellingPrice) * v.piecesPerCarton, 0);
                        const exceeds = cartons > cAvail;
                        return (
                          <div className="space-y-2">
                            <p className="text-xs" style={{ color: 'var(--muted)' }}>
                              Available: <span className="font-semibold" style={{ color: 'var(--foreground)' }}>{cAvail} cartons</span>
                              {exceeds && <span style={{ color: 'var(--danger)' }}> — exceeds stock</span>}
                            </p>
                            <StartPriceBar
                              t={t}
                              remembered={item.remembered}
                              price={item.baseUsd ? fmtPrice(fromUsd(item.baseUsd)) : '—'}
                              unit={t.sendConsignment.perCartonShort}
                              on={item.changePrice}
                              onToggle={() => toggleChangePrice(i)}
                              was={
                                item.changePrice && item.baseUsd && Math.abs((parseFloat(toUsd(item.cartonPrice)) || 0) - parseFloat(item.baseUsd)) > 0.00005
                                  ? fmtPrice(fromUsd(item.baseUsd))
                                  : null
                              }
                            />
                            {item.changePrice && (
                            <div>
                              <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                                Price the mini owes per carton
                              </label>
                              <input
                                value={item.cartonPrice}
                                onChange={setGroupCartonPrice(i)}
                                placeholder="0.00"
                                type="number"
                                min="0"
                                step="0.0001"
                                className="input w-full"
                              />
                            </div>
                            )}
                            {(cartons > 0 || looseTotal(item) > 0) && (
                              <div className="rounded-lg px-3 py-2 text-xs" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
                                {cartons > 0 && (
                                  <div className="flex justify-between py-0.5 font-semibold">
                                    <span style={{ color: 'var(--foreground)' }}>{cartons} carton{cartons > 1 ? 's' : ''}</span>
                                    <span style={{ color: 'var(--foreground)' }}>{fmtPrice(fromUsd((cartonUsd * cartons).toFixed(4)))}</span>
                                  </div>
                                )}
                                {/* Only the sizes chosen as loose pieces */}
                                {gv
                                  .filter((v) => (item.loose[v.variantId] ?? 0) > 0)
                                  .map((v) => (
                                    <div key={v.variantId} className="flex justify-between py-0.5">
                                      <span className="capitalize" style={{ color: 'var(--foreground)' }}>
                                        {v.label}
                                        <span style={{ color: 'var(--muted)' }}> · {item.loose[v.variantId]} pcs</span>
                                      </span>
                                      <span style={{ color: 'var(--foreground)' }}>
                                        {fmtPrice(((item.loose[v.variantId] ?? 0) * piecePriceOf(item, v)).toFixed(4))}
                                      </span>
                                    </div>
                                  ))}
                                {looseTotal(item) > 0 && (
                                  <div className="flex gap-3 pt-1 mt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                                    <Button variant="link" className="text-xs" onClick={() => setLooseFor(i)}>{t.loosePieces.edit}</Button>
                                    <Button variant="link" className="text-xs" onClick={() => updateLoose(i, {})}>{t.loosePieces.clear}</Button>
                                    <span className="ml-auto font-semibold" style={{ color: 'var(--success)' }}>
                                      {fmtPrice(rowTotal(item).toFixed(4))}
                                    </span>
                                  </div>
                                )}
                                {!groupStockOk(item) && (
                                  <p className="mt-1" style={{ color: 'var(--danger)' }}>{t.loosePieces.overStock}</p>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })()
                    ) : (
                      <>
                    {/* Stock info */}
                    {matchedProduct && ppc && (
                      <p className="text-xs mb-2" style={{ color: 'var(--muted)' }}>
                        Available: <span className="font-semibold" style={{ color: 'var(--foreground)' }}>{stockInCartons} cartons</span> ({matchedProduct.totalAvailable} pcs)
                        {!isNaN(totalPieces) && totalPieces > matchedProduct.totalAvailable && (
                          <span style={{ color: 'var(--danger)' }}> — exceeds stock</span>
                        )}
                      </p>
                    )}

                    {item.baseUsd && (
                      <StartPriceBar
                        t={t}
                        remembered={item.remembered}
                        price={fmtPrice(fromUsd(item.baseUsd))}
                        unit={t.sendConsignment.perPieceShort}
                        on={item.changePrice}
                        onToggle={() => toggleChangePrice(i)}
                        was={
                          item.changePrice && Math.abs((parseFloat(toUsd(item.agreedUnitPrice)) || 0) - parseFloat(item.baseUsd)) > 0.00005
                            ? fmtPrice(fromUsd(item.baseUsd))
                            : null
                        }
                      />
                    )}

                    {(item.changePrice || !item.baseUsd) && (
                    <>
                    {/* Mode toggle */}
                    <div className="flex gap-1 mb-2">
                      <Button variant="pill" active={item.priceMode === 'manual'}
                        type="button"
                        onClick={() => setMode(i, 'manual')}
                      >
                        {t.sendConsignment.manual}
                      </Button>
                      <Button variant="pill" active={item.priceMode === 'pct'}
                        type="button"
                        onClick={() => setMode(i, 'pct')}
                      >
                        {t.sendConsignment.pctMarkup}
                      </Button>
                    </div>

                    {/* Manual mode */}
                    {item.priceMode === 'manual' && (
                      <div className="space-y-2">
                        {ppc && (
                          <div>
                            <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                              Carton price ({ppc} pcs)
                            </label>
                            <input
                              value={item.cartonPrice}
                              onChange={handleCartonPriceChange(i)}
                              placeholder="Carton price"
                              type="number"
                              min="0"
                              step="0.0001"
                              className="input w-full"
                            />
                          </div>
                        )}
                        <div>
                          {ppc && <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>Unit price per piece</label>}
                          <input
                            value={item.agreedUnitPrice}
                            onChange={handleUnitPriceChange(i)}
                            placeholder={t.sendConsignment.pricePlaceholder}
                            type="number"
                            min="0"
                            step="0.0001"
                            className="input w-full"
                          />
                        </div>
                      </div>
                    )}

                    {/* Pct markup mode */}
                    {item.priceMode === 'pct' && (
                      <div className="space-y-2">
                        <input
                          value={item.unitCost}
                          onChange={(e) => handleUnitCostChange(i, e.target.value)}
                          placeholder={t.sendConsignment.unitCost}
                          type="number"
                          min="0"
                          step="0.0001"
                          className="input w-full"
                        />
                        <div>
                          <div className="flex justify-between items-center mb-1">
                            <span className="text-xs" style={{ color: 'var(--muted)' }}>{t.sendConsignment.markup}</span>
                            <span className="text-xs font-bold" style={{ color: 'var(--primary)' }}>{item.markupPct}%</span>
                          </div>
                          <input
                            type="range"
                            min="0"
                            max="300"
                            step="1"
                            value={item.markupPct}
                            onChange={(e) => handleMarkupChange(i, parseInt(e.target.value, 10))}
                            className="w-full"
                            style={{ accentColor: 'var(--primary)' }}
                          />
                          <div className="flex justify-between text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                            <span>0%</span>
                            <span>300%</span>
                          </div>
                        </div>
                        {ppc && (
                          <div>
                            <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                              Carton price ({ppc} pcs)
                            </label>
                            <input
                              value={item.cartonPrice}
                              onChange={handleCartonPriceChange(i)}
                              placeholder="Carton price"
                              type="number"
                              min="0"
                              step="0.0001"
                              className="input w-full"
                            />
                          </div>
                        )}
                        <div>
                          <label className="block text-xs mb-1" style={{ color: 'var(--muted)' }}>
                            {ppc ? `${t.sendConsignment.sellingPrice} (per piece)` : t.sendConsignment.sellingPrice}
                          </label>
                          <input
                            value={item.agreedUnitPrice}
                            onChange={handleUnitPriceChange(i)}
                            placeholder={t.sendConsignment.pricePlaceholder}
                            type="number"
                            min="0"
                            step="0.0001"
                            className="input w-full"
                          />
                        </div>
                      </div>
                    )}

                    </>
                    )}

                    {/* Below-cost warning */}
                    {isBelowCost(item) && (
                      <div className="rounded-lg px-3 py-2 mt-2 text-xs font-medium" style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid var(--danger)', color: 'var(--danger)' }}>
                        Selling price ({fmtPrice(item.agreedUnitPrice)}/pc) is at or below cost ({fmtPrice(item.unitCost)}/pc). You will make a loss on this item.
                      </div>
                    )}

                    {/* Price summary */}
                    {parseFloat(item.agreedUnitPrice) > 0 && (
                      <div className="rounded-lg px-3 py-2 mt-2 text-xs" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
                        <div className="flex justify-between">
                          <span style={{ color: 'var(--muted)' }}>Per piece</span>
                          <span className="font-medium" style={{ color: 'var(--foreground)' }}>{fmtPrice(item.agreedUnitPrice)}</span>
                        </div>
                        {ppc && (
                          <div className="flex justify-between mt-1">
                            <span style={{ color: 'var(--muted)' }}>Per carton ({ppc} pcs)</span>
                            <span className="font-semibold" style={{ color: 'var(--foreground)' }}>{fmtPrice((parseFloat(item.agreedUnitPrice) * ppc).toFixed(4))}</span>
                          </div>
                        )}
                        {!isNaN(totalPieces) && totalPieces > 0 && (
                          <div className="flex justify-between mt-1 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                            <span style={{ color: 'var(--muted)' }}>
                              Total ({ppc
                                ? <>{cartonQty > 0 ? `${cartonQty} carton${cartonQty > 1 ? 's' : ''}` : ''}{extraPcs > 0 ? `${cartonQty > 0 ? ' + ' : ''}${extraPcs} pcs` : ''} · {totalPieces} pcs</>
                                : <>{totalPieces} pcs</>
                              })
                            </span>
                            <span className="font-bold" style={{ color: isBelowCost(item) ? 'var(--danger)' : 'var(--success)' }}>
                              {fmtPrice((parseFloat(item.agreedUnitPrice) * totalPieces).toFixed(4))}
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Optional team going out with these goods — record only, no ledger
              effect. Stays collapsed to an "add" link until someone is added. */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-medium" style={{ color: 'var(--muted)' }}>
                {t.sendConsignment.team}
              </label>
              <Button variant="link" type="button" onClick={addTeamMember} className="text-xs">
                {t.sendConsignment.addTeamMember}
              </Button>
            </div>
            <p className="text-xs mb-2" style={{ color: 'var(--muted)' }}>{t.sendConsignment.teamHint}</p>
            {team.length > 0 && (
              <div className="space-y-2">
                {team.map((m, i) => (
                  <div key={i} className="flex gap-2 items-start">
                    <input
                      value={m.name}
                      onChange={setTeamField(i, 'name')}
                      placeholder={t.sendConsignment.teamNamePlaceholder}
                      className="input"
                      style={{ flex: 2 }}
                    />
                    <input
                      value={m.phone}
                      onChange={setTeamField(i, 'phone')}
                      placeholder={t.sendConsignment.teamPhonePlaceholder}
                      className="input"
                      style={{ flex: 1.5 }}
                    />
                    <Button variant="icon" size="sm" tone="danger"
                      type="button"
                      onClick={() => removeTeamMember(i)}
                      className="flex-shrink-0"
                    >
                      ✕
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Owner only: the shop's quantity discount on everything given. */}
        {isOwner && discountTiers?.enabled && (
          <div className="rounded-xl border px-3 py-2.5 mt-4 flex items-center justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
            <div>
              <div className="text-sm font-medium" style={{ color: 'var(--foreground)' }}>{t.giveDiscount.toggle}</div>
              <div className="text-xs" style={{ color: 'var(--muted)' }}>
                {t.giveDiscount.hint(
                  Number(discountTiers.halfDozenPercent),
                  Number(discountTiers.dozenPercent),
                  Number(discountTiers.cartonPercent),
                )}
              </div>
            </div>
            <Switch checked={applyDiscount} onChange={setApplyDiscount} />
          </div>
        )}

        {/* Grand total */}
        {items.some(rowHasValue) && (
          <div
            className="rounded-xl p-3.5 mt-4"
            // Highlighted: the summary is what gets confirmed.
            style={{
              background: 'color-mix(in srgb, var(--primary) 9%, var(--card))',
              border: '1.5px solid color-mix(in srgb, var(--primary) 45%, transparent)',
              boxShadow: '0 4px 18px -8px color-mix(in srgb, var(--primary) 55%, transparent)',
            }}
          >
            <div className="text-xs font-bold uppercase tracking-wide mb-2" style={{ color: 'var(--primary)' }}>Summary</div>
            {items.map((it, i) => {
              if (!rowHasValue(it)) return null;
              const pieces = rowPieces(it);
              const q = parseInt(it.quantity, 10);
              const extra = parseInt(it.extraPieces, 10) || 0;
              const loose = it.groupId ? looseTotal(it) : 0;
              const cartonword = it.groupId
                ? `${q > 0 ? `${q} carton${q > 1 ? 's' : ''}` : ''}${loose > 0 ? `${q > 0 ? ' + ' : ''}${loose} ${t.loosePieces.summary.toLowerCase()}` : ''} (${pieces} pcs)`
                : it.piecesPerCarton
                ? `${q > 0 ? `${q} carton${q > 1 ? 's' : ''}` : ''}${extra > 0 ? `${q > 0 ? ' + ' : ''}${extra} pcs` : ''} (${pieces} pcs)`
                : `${pieces} pcs`;
              return (
                <div key={i} className="flex justify-between text-xs py-0.5">
                  <span style={{ color: 'var(--foreground)' }}>
                    <span className="capitalize">{it.productName}</span>
                    {' '}
                    <span style={{ color: 'var(--muted)' }}>{cartonword}</span>
                  </span>
                  <span className="font-medium" style={{ color: 'var(--foreground)' }}>{fmtPrice(rowTotal(it).toFixed(4))}</span>
                </div>
              );
            })}
            {discountOn && items.reduce((s, it) => s + rowDiscount(it), 0) > 0 && (
              <div className="flex justify-between text-xs pt-1.5 mt-1.5 border-t" style={{ borderColor: 'var(--border)' }}>
                <span style={{ color: 'var(--foreground)' }}>{t.giveDiscount.discountLine}</span>
                <span className="font-semibold" style={{ color: 'var(--success)' }}>
                  − {fmtPrice(items.reduce((s, it) => s + rowDiscount(it), 0).toFixed(4))}
                </span>
              </div>
            )}
            <div className="flex justify-between text-sm font-bold pt-1.5 mt-1.5 border-t" style={{ borderColor: 'var(--border)' }}>
              <span style={{ color: 'var(--foreground)' }}>
                Grand Total
                <span className="font-normal text-xs ml-1" style={{ color: 'var(--muted)' }}>
                  ({items.reduce((s, it) => s + rowPieces(it), 0)} pcs)
                </span>
              </span>
              <span style={{ color: 'var(--success)' }}>
                {fmtPrice(items.reduce((s, it) => s + rowTotal(it) - rowDiscount(it), 0).toFixed(4))}
              </span>
            </div>
          </div>
        )}

        {looseFor !== null && items[looseFor]?.groupVariants && (
          <LoosePiecesPopup
            productName={items[looseFor].productName}
            sizes={items[looseFor].groupVariants!.map((v) => ({
              variantId: v.variantId,
              label: v.label,
              // What's left of this size after the cartons on the row.
              left: Math.max(0, v.available - (parseInt(items[looseFor].quantity, 10) || 0) * v.piecesPerCarton),
              inStock: v.available,
              price: fmtPrice(piecePriceOf(items[looseFor], v).toFixed(4)),
            }))}
            initial={items[looseFor].loose}
            onDone={(loose) => {
              updateLoose(looseFor, loose);
              setLooseFor(null);
            }}
            onClose={() => setLooseFor(null)}
          />
        )}

        {/* Note last, just above the buttons — the main fields stay at the top. */}
        <div className="mt-4">
          <label className="block text-xs font-semibold mb-1 uppercase tracking-wide" style={{ color: 'var(--muted)' }}>{t.sendConsignment.note}</label>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t.sendConsignment.notePlaceholder}
            className="input"
          />
        </div>

        {error && <p className="mt-3 text-sm" style={{ color: 'var(--danger)' }}>{error}</p>}

        <div className="flex gap-2 mt-5">
          <Button variant="secondary" onClick={onClose} className="flex-1">{t.common.cancel}</Button>
          <Button variant="primary"
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending || !canSubmit}
            className="flex-1"
          >
            {mutation.isPending ? t.sendConsignment.submitting : (submitLabel ?? t.sendConsignment.submit)}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * Where a row's price comes from — the last price given to this recipient, or
 * the selling price the first time — with the "Change price" switch. When the
 * price has been changed, shows what it was.
 */
function StartPriceBar({
  t,
  remembered,
  price,
  unit,
  on,
  onToggle,
  was,
}: {
  t: ReturnType<typeof useT>;
  remembered: boolean;
  price: string;
  unit: string;
  on: boolean;
  onToggle: () => void;
  was: string | null;
}) {
  return (
    <div className="rounded-lg px-3 py-2 mb-2 space-y-1.5" style={{ background: 'var(--card)', border: '1px solid var(--border)' }}>
      <div className="flex justify-between gap-2 text-xs">
        <span style={{ color: 'var(--muted)' }}>{remembered ? t.sendConsignment.lastGiven : t.sendConsignment.firstGive}</span>
        <span className="font-semibold tabular-nums" style={{ color: 'var(--foreground)' }}>
          {price} / {unit}
        </span>
      </div>
      <label className="flex items-center gap-2 cursor-pointer select-none">
        <Switch checked={on} onChange={() => onToggle()} />
        <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
          {t.sendConsignment.changePrice}
        </span>
        {was && (
          <span className="ml-auto text-[11px] tabular-nums" style={{ color: 'var(--muted)' }}>
            {t.sendConsignment.priceWas(was)}
          </span>
        )}
      </label>
      {on && <p className="text-[11px]" style={{ color: 'var(--muted)' }}>{t.sendConsignment.priceNextDefault}</p>}
    </div>
  );
}

