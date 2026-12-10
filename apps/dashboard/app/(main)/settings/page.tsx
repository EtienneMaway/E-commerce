'use client';

import Link from 'next/link';

import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { currencyApi, quantityDiscountsApi, accountApi } from '../../../lib/api';
import { QK } from '../../../lib/query-keys';
import { formatDate } from '../../../lib/utils';
import { useT } from '../../../lib/i18n';
import { usePermissions } from '../../../lib/permissions';
import { useCurrencyStore } from '../../../store/currency.store';
import { formatMoney } from '../../../lib/currency';
import { useOwnerOnlyPage } from '../../../hooks/use-owner-only';
import { usePrinterStore } from '../../../store/printer.store';
import { useAuthStore } from '../../../store/auth.store';
import { useRouter } from 'next/navigation';
import { getErrorMessage } from '../../../lib/utils';
import {
  isWebBluetoothSupported,
  requestPrinter,
  testPrint,
} from '../../../lib/bluetooth-printer';
import { Button } from '../../../components/ui/Button';

export default function SettingsPage() {
  const t = useT();
  const { can } = usePermissions();
  const canManageShops = can('shops.manage');
  const qc = useQueryClient();
  const { displayCurrency, toggle } = useCurrencyStore();
  const isOwner = useOwnerOnlyPage();

  const { data: rateData, isLoading } = useQuery({
    queryKey: QK.exchangeRate,
    queryFn: currencyApi.getRate,
    retry: false,
    enabled: isOwner,
  });

  const [rateInput, setRateInput] = useState('');
  const [sellingRateInput, setSellingRateInput] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [sellingRateSavedMsg, setSellingRateSavedMsg] = useState('');
  const [error, setError] = useState('');
  const [sellingRateError, setSellingRateError] = useState('');

  useEffect(() => {
    if (rateData?.usdToFcRate) setRateInput(rateData.usdToFcRate);
    if (rateData?.sellingRate) setSellingRateInput(rateData.sellingRate);
  }, [rateData]);

  // ── Global rate mutation ──────────────────────────────────────────────────
  const rateMutation = useMutation({
    mutationFn: (rate: string) => currencyApi.setRate({ usdToFcRate: rate }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.exchangeRate });
      setSavedMsg(t.settings.rateSaved);
      setError('');
      setTimeout(() => setSavedMsg(''), 3000);
    },
    onError: () => { setError(t.settings.rateError); setSavedMsg(''); },
  });

  const handleRateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = parseFloat(rateInput);
    if (isNaN(n) || n <= 0) { setError(t.settings.rateInvalid); return; }
    setError('');
    rateMutation.mutate(rateInput);
  };

  // ── Selling rate mutation ─────────────────────────────────────────────────
  const sellingRateMutation = useMutation({
    mutationFn: (rate: string) =>
      currencyApi.setRate({ usdToFcRate: rateData?.usdToFcRate ?? rateInput, sellingRate: rate }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.exchangeRate });
      setSellingRateSavedMsg(t.settings.sellingRateSaved);
      setSellingRateError('');
      setTimeout(() => setSellingRateSavedMsg(''), 3000);
    },
    onError: () => { setSellingRateError(t.settings.rateError); setSellingRateSavedMsg(''); },
  });

  const handleSellingRateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const n = parseFloat(sellingRateInput);
    if (isNaN(n) || n <= 0) { setSellingRateError(t.settings.rateInvalid); return; }
    setSellingRateError('');
    sellingRateMutation.mutate(sellingRateInput);
  };

  const previewUsd = '100.00';

  // Inverted-rate detection: warn when Current Market Rate > System Selling Rate.
  // Compare against typed inputs (so the warning reacts live) but only when
  // both are valid positive numbers.
  const sysNum = parseFloat(rateInput);
  const buyNum = parseFloat(sellingRateInput);
  const ratesInverted =
    !isNaN(sysNum) && sysNum > 0 &&
    !isNaN(buyNum) && buyNum > 0 &&
    sysNum < buyNum;

  if (!isOwner) return null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{t.settings.title}</h1>
          <p className="page-sub">{t.settings.sub}</p>
        </div>
      </div>

      <div className="page-content space-y-6" style={{ maxWidth: '1200px' }}>

        {/* ── Inverted-rate warning ───────────────────────────────────── */}
        {ratesInverted && (
          <div
            className="rounded-2xl flex gap-3 items-start anim-fade-up"
            style={{
              padding: '16px 20px',
              background: 'var(--danger-light)',
              border: '1px solid rgba(var(--danger-rgb), 0.35)',
            }}
          >
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 text-base"
              style={{ background: 'rgba(var(--danger-rgb), 0.18)' }}
              aria-hidden
            >
              ⚠️
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-sm" style={{ color: 'var(--danger)' }}>
                {t.settings.invertedTitle}
              </p>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--danger)', opacity: 0.85 }}>
                {t.settings.invertedBody(sysNum.toString(), buyNum.toString())}
              </p>
            </div>
          </div>
        )}

        {/* Desktop: two columns — money & rates on the left, business & preferences on the
            right. Phones keep one column in the original order (A, B, C below). */}
        <div className="grid gap-6 items-start lg:grid-cols-2 lg:grid-rows-[auto_1fr]">
        {/* Business & preferences, upper half */}
        <div className="space-y-6 lg:col-start-2 lg:row-start-1">
        {/* ── Business & branches ─────────────────────────────────────── */}
        {canManageShops && (
          <Link href="/settings/business" className="card block" style={{ padding: '24px' }}>
            <h2 className="font-bold text-sm mb-1" style={{ color: 'var(--foreground)' }}>
              {t.shops.manageTitle}
            </h2>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              {t.shops.manageSubtitle}
            </p>
          </Link>
        )}

        {/* ── Currency display toggle ─────────────────────────────────── */}
        <div className="card" style={{ padding: '24px' }}>
          <h2 className="font-bold text-sm mb-1" style={{ color: 'var(--foreground)' }}>
            {t.settings.displayCurrency}
          </h2>
          <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
            {t.settings.displayCurrencySub}
          </p>
          <div className="flex gap-2">
            {(['USD', 'FC'] as const).map((c) => (
              <Button variant="secondary"
                key={c}
                onClick={() => displayCurrency !== c && toggle()}
                style={{
                  fontSize: '13px',
                  padding: '7px 20px',
                  fontWeight: displayCurrency === c ? 700 : 400,
                  background: displayCurrency === c ? 'var(--primary)' : 'var(--surface)',
                  color: displayCurrency === c ? '#fff' : 'var(--foreground)',
                  border: `1px solid ${displayCurrency === c ? 'var(--primary)' : 'var(--border)'}`,
                }}
              >
                {c === 'USD' ? '$ USD' : 'FC'}
              </Button>
            ))}
          </div>
        </div>

        </div>
        {/* Money & rates + printer (desktop: left column, spanning both rows) */}
        <div className="space-y-6 lg:col-start-1 lg:row-start-1 lg:row-span-2">
        {/* ── Global exchange rate ────────────────────────────────────── */}
        {/* /settings itself is always reachable (password, language, printer),
            so the owner-only cards inside it are gated individually. */}
        {can('currency.rates') && (
        <>
        <div className="card" style={{ padding: '24px' }}>
          <h2 className="font-bold text-sm mb-1" style={{ color: 'var(--foreground)' }}>
            {t.settings.exchangeRate}
          </h2>
          <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
            {t.settings.exchangeRateSub}
          </p>

          {isLoading ? (
            <div className="loading-state"><div className="spinner" /></div>
          ) : (
            <form onSubmit={handleRateSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--foreground)' }}>
                  {t.settings.rateLabel}
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium" style={{ color: 'var(--muted)' }}>$1 =</span>
                  <input
                    type="number"
                    min="0.0001"
                    step="any"
                    value={rateInput}
                    onChange={(e) => setRateInput(e.target.value)}
                    placeholder="e.g. 2700"
                    className="input flex-1"
                    style={{ maxWidth: '160px' }}
                  />
                  <span className="text-sm font-medium" style={{ color: 'var(--muted)' }}>FC</span>
                </div>
              </div>

              {rateInput && !isNaN(parseFloat(rateInput)) && parseFloat(rateInput) > 0 && (
                <div
                  className="rounded-xl px-4 py-3 text-xs"
                  style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                >
                  <span style={{ color: 'var(--muted)' }}>{t.settings.preview}: </span>
                  <span className="font-semibold" style={{ color: 'var(--foreground)' }}>
                    {formatMoney(previewUsd, 'USD', rateInput)} = {formatMoney(previewUsd, 'FC', rateInput)}
                  </span>
                </div>
              )}

              {error && <p className="text-xs" style={{ color: 'var(--danger)' }}>{error}</p>}
              {savedMsg && <p className="text-xs font-semibold" style={{ color: 'var(--success)' }}>{savedMsg}</p>}

              <div className="flex items-center gap-3">
                <Button variant="primary" type="submit" disabled={rateMutation.isPending}>
                  {rateMutation.isPending ? t.settings.rateSaving : t.settings.rateSave}
                </Button>
                {rateData?.updatedAt && (
                  <span className="text-xs" style={{ color: 'var(--muted)' }}>
                    {t.settings.rateLastUpdated}: {formatDate(rateData.updatedAt)}
                  </span>
                )}
              </div>
            </form>
          )}
        </div>

        {/* ── Selling rate (distinct color) ───────────────────────────── */}
        <div
          className="rounded-2xl shadow-sm"
          style={{
            padding: '24px',
            background: 'var(--card)',
            border: '2px solid var(--warning)',
            boxShadow: '0 0 16px rgba(var(--warning-rgb), 0.12)',
          }}
        >
          <div className="flex items-center gap-2 mb-1">
            <div
              className="rounded-full"
              style={{ width: 8, height: 8, background: 'var(--warning)', flexShrink: 0 }}
            />
            <h2 className="font-bold text-sm" style={{ color: 'var(--warning)' }}>
              {t.settings.sellingRate}
            </h2>
          </div>
          <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
            {t.settings.sellingRateSub}
          </p>

          {isLoading ? (
            <div className="loading-state"><div className="spinner" /></div>
          ) : (
            <form onSubmit={handleSellingRateSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--warning)' }}>
                  {t.settings.sellingRateLabel}
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium" style={{ color: 'var(--muted)' }}>$1 =</span>
                  <input
                    type="number"
                    min="0.0001"
                    step="any"
                    value={sellingRateInput}
                    onChange={(e) => setSellingRateInput(e.target.value)}
                    placeholder="e.g. 2750"
                    className="input flex-1"
                    style={{ maxWidth: '160px', borderColor: 'rgba(var(--warning-rgb), 0.4)' }}
                  />
                  <span className="text-sm font-medium" style={{ color: 'var(--muted)' }}>FC</span>
                </div>
              </div>

              {sellingRateInput && !isNaN(parseFloat(sellingRateInput)) && parseFloat(sellingRateInput) > 0 && (
                <div
                  className="rounded-xl px-4 py-3 text-xs"
                  style={{ background: 'var(--warning-light)', border: '1px solid rgba(var(--warning-rgb), 0.2)' }}
                >
                  <span style={{ color: 'var(--muted)' }}>{t.settings.preview}: </span>
                  <span className="font-semibold" style={{ color: 'var(--foreground)' }}>
                    {formatMoney(previewUsd, 'USD', sellingRateInput)} = {formatMoney(previewUsd, 'FC', sellingRateInput)}
                  </span>
                </div>
              )}

              {sellingRateError && <p className="text-xs" style={{ color: 'var(--danger)' }}>{sellingRateError}</p>}
              {sellingRateSavedMsg && <p className="text-xs font-semibold" style={{ color: 'var(--success)' }}>{sellingRateSavedMsg}</p>}

              <Button variant="secondary"
                type="submit"
                disabled={sellingRateMutation.isPending}
                style={{
                  background: 'var(--warning)',
                  color: '#fff',
                  boxShadow: '0 2px 8px rgba(var(--warning-rgb), 0.35)',
                }}
              >
                {sellingRateMutation.isPending ? t.settings.rateSaving : t.settings.rateSave}
              </Button>
            </form>
          )}
        </div>
        </>
        )}

        {/* Device setting; sits under the rates so both columns end at a similar height. */}
        <ThermalPrinterCard />
        </div>
        {/* Business & preferences, lower half (desktop: right column, under business & currency) */}
        <div className="space-y-6 lg:col-start-2 lg:row-start-2">
        {can('pricing.catalog') && <QuantityDiscountsCard />}
        </div>
        </div>

        {/* Every signed-in user can close their own account — this is not an
            owner privilege, and Google Play requires an in-app route to it. */}
        <DeleteAccountCard />
      </div>
    </div>
  );
}

function QuantityDiscountsCard() {
  const t = useT();
  const qc = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: QK.quantityDiscounts,
    queryFn: quantityDiscountsApi.get,
    retry: false,
  });

  const [enabled, setEnabled] = useState(false);
  const [halfDozen, setHalfDozen] = useState('');
  const [dozen, setDozen] = useState('');
  const [carton, setCarton] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!data) return;
    setEnabled(data.enabled);
    setHalfDozen(data.halfDozenPercent);
    setDozen(data.dozenPercent);
    setCarton(data.cartonPercent);
  }, [data]);

  const mutation = useMutation({
    mutationFn: () =>
      quantityDiscountsApi.update({
        enabled,
        halfDozenPercent: parseFloat(halfDozen) || 0,
        dozenPercent: parseFloat(dozen) || 0,
        cartonPercent: parseFloat(carton) || 0,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK.quantityDiscounts });
      setSavedMsg(t.settings.qdSaved);
      setError('');
      setTimeout(() => setSavedMsg(''), 3000);
    },
    onError: () => { setError(t.settings.qdError); setSavedMsg(''); },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const vals = [halfDozen, dozen, carton].map((v) => parseFloat(v) || 0);
    if (vals.some((n) => n < 0 || n > 100)) { setError(t.settings.qdInvalid); return; }
    setError('');
    mutation.mutate();
  };

  // Warn when a larger tier is configured with a smaller percentage than a
  // smaller tier — the max-of-met-tiers rule tolerates it, but it means buyers
  // get less for buying more, which is usually a mistake.
  const h = parseFloat(halfDozen) || 0;
  const d = parseFloat(dozen) || 0;
  const c = parseFloat(carton) || 0;
  const tierWarn = enabled && (d < h || c < d);

  const fields: { label: string; value: string; set: (v: string) => void; hint?: string }[] = [
    { label: t.settings.qdHalfDozen, value: halfDozen, set: setHalfDozen },
    { label: t.settings.qdDozen, value: dozen, set: setDozen },
    { label: t.settings.qdCarton, value: carton, set: setCarton, hint: t.settings.qdCartonHint },
  ];

  return (
    <div className="card" style={{ padding: '24px' }}>
      <h2 className="font-bold text-sm mb-1" style={{ color: 'var(--foreground)' }}>
        {t.settings.qd}
      </h2>
      <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
        {t.settings.qdSub}
      </p>

      {isLoading ? (
        <div className="loading-state"><div className="spinner" /></div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Enable toggle */}
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              style={{ marginTop: 2, width: 16, height: 16, accentColor: 'var(--primary)' }}
            />
            <span>
              <span className="block font-semibold text-xs" style={{ color: 'var(--foreground)' }}>
                {t.settings.qdEnable}
              </span>
              <span className="block text-xs mt-0.5" style={{ color: 'var(--muted)' }}>
                {t.settings.qdEnableSub}
              </span>
            </span>
          </label>

          {/* Tier percentages */}
          <div className="space-y-3" style={{ opacity: enabled ? 1 : 0.5 }}>
            {fields.map((f) => (
              <div key={f.label}>
                <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--foreground)' }}>
                  {f.label}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="any"
                    value={f.value}
                    disabled={!enabled}
                    onChange={(e) => f.set(e.target.value)}
                    placeholder="0"
                    className="input"
                    style={{ maxWidth: '120px' }}
                  />
                  <span className="text-sm font-medium" style={{ color: 'var(--muted)' }}>
                    {t.settings.qdPercent}
                  </span>
                </div>
                {f.hint && (
                  <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>{f.hint}</p>
                )}
              </div>
            ))}
          </div>

          {tierWarn && (
            <p className="text-xs" style={{ color: 'var(--warning)' }}>⚠️ {t.settings.qdTierWarn}</p>
          )}
          {error && <p className="text-xs" style={{ color: 'var(--danger)' }}>{error}</p>}
          {savedMsg && <p className="text-xs font-semibold" style={{ color: 'var(--success)' }}>{savedMsg}</p>}

          <Button variant="primary" type="submit" disabled={mutation.isPending}>
            {mutation.isPending ? t.settings.qdSaving : t.settings.qdSave}
          </Button>
        </form>
      )}
    </div>
  );
}

function ThermalPrinterCard() {
  const t = useT();
  const { printer, setPrinter } = usePrinterStore();
  const [pairState, setPairState] = useState<'idle' | 'pairing'>('idle');
  const [testState, setTestState] = useState<'idle' | 'testing' | 'ok' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const supported = typeof window !== 'undefined' && isWebBluetoothSupported();

  async function handlePair() {
    setErrorMsg('');
    setPairState('pairing');
    try {
      const p = await requestPrinter();
      if (p) setPrinter(p);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPairState('idle');
    }
  }

  async function handleTest() {
    if (!printer) return;
    setErrorMsg('');
    setTestState('testing');
    try {
      await testPrint(printer);
      setTestState('ok');
      setTimeout(() => setTestState('idle'), 2500);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      setTestState('error');
    }
  }

  return (
    <div className="card" style={{ padding: '24px' }}>
      <h2 className="font-bold text-sm mb-1" style={{ color: 'var(--foreground)' }}>
        {t.settings.printerSection}
      </h2>
      <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
        {t.settings.printerSectionSub}
      </p>

      {!supported ? (
        <div
          className="rounded-xl px-4 py-3 text-xs"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--muted)' }}
        >
          {t.settings.printerNotSupported}
        </div>
      ) : (
        <>
          {printer ? (
            <div className="space-y-3">
              <div
                className="rounded-xl px-4 py-3 flex items-center justify-between gap-3"
                style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
              >
                <div className="min-w-0">
                  <p className="text-xs" style={{ color: 'var(--muted)' }}>{t.settings.printerPaired}</p>
                  <p className="font-semibold text-sm truncate" style={{ color: 'var(--foreground)' }}>
                    🖨️ {printer.name}
                  </p>
                </div>
              </div>
              <div className="flex gap-2 flex-wrap">
                <Button variant="secondary"
                  onClick={handleTest}
                  disabled={testState === 'testing'}
                  style={{ opacity: testState === 'testing' ? 0.6 : 1 }}
                >
                  {testState === 'testing' ? t.settings.printerTesting : t.settings.printerTest}
                </Button>
                <Button variant="ghost" onClick={() => setPrinter(null)}>
                  {t.settings.printerForget}
                </Button>
              </div>
              {testState === 'ok' && (
                <p className="text-xs" style={{ color: 'var(--success)' }}>
                  ✓ {t.settings.printerTestOk}
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div
                className="rounded-xl px-4 py-3 text-xs"
                style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--muted)' }}
              >
                {t.settings.printerNoneTitle}
              </div>
              <Button variant="primary"
                onClick={handlePair}
                disabled={pairState === 'pairing'}
                style={{ opacity: pairState === 'pairing' ? 0.6 : 1 }}
              >
                {pairState === 'pairing' ? t.settings.printerPairing : t.settings.printerPairBtn}
              </Button>
            </div>
          )}

          {errorMsg && (
            <p className="text-xs mt-3" style={{ color: 'var(--danger)' }}>
              {errorMsg}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** The refusals `DELETE /users/me` answers with a 409 and a `code` (users.service). */
type DeletionBlocker = 'OWNS_BUSINESS' | 'ACTIVE_EMPLOYMENT' | 'UNRETURNED_STOCK' | 'PENDING_HANDOVER';

const DELETION_BLOCKERS: readonly DeletionBlocker[] = [
  'OWNS_BUSINESS',
  'ACTIVE_EMPLOYMENT',
  'UNRETURNED_STOCK',
  'PENDING_HANDOVER',
];

function deletionBlockerOf(err: unknown): DeletionBlocker | null {
  const code = (err as { response?: { data?: { code?: unknown } } })?.response?.data?.code;
  return DELETION_BLOCKERS.find((c) => c === code) ?? null;
}

/**
 * Account deletion — the web half of the flow that already exists on mobile
 * (`apps/mobile/app/account/delete.tsx`). Same endpoint, same typed-token plus
 * password confirmation, same 7-day grace window enforced by the API.
 *
 * Deliberately outside the `can('currency.rates')` gate: closing your own
 * account belongs to the always-on core, like changing your password or
 * quitting a job. `useOwnerOnlyPage` already keeps the whole page away from
 * Employer mode, so anyone who reaches this card is acting as themselves.
 */
function DeleteAccountCard() {
  const t = useT();
  const router = useRouter();
  const logout = useAuthStore((s) => s.logout);

  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  // A refusal the user can act on (§3.13), shown as guidance instead of an
  // error line: they did nothing wrong, they have one step left to take first.
  const [blocker, setBlocker] = useState<DeletionBlocker | null>(null);

  const blockerText: Record<DeletionBlocker, string> = {
    OWNS_BUSINESS: t.shops.deleteBlockedOwnsBusiness,
    ACTIVE_EMPLOYMENT: t.shops.deleteBlockedEmployment,
    UNRETURNED_STOCK: t.shops.deleteBlockedStock,
    PENDING_HANDOVER: t.shops.deleteBlockedHandover,
  };

  const canSubmit =
    confirmation.trim().toUpperCase() === t.settings.deletePromptToken &&
    password.length > 0 &&
    !submitting;

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError('');
    setBlocker(null);
    try {
      const { expiresAt } = await accountApi.deleteAccount({ password });
      // Tell them the restore deadline before the session goes away, since
      // after logout there is no authenticated screen left to show it on.
      window.alert(t.settings.deleteSuccess(formatDate(expiresAt)));
      logout();
      router.replace('/login');
    } catch (err) {
      const code = deletionBlockerOf(err);
      if (code) setBlocker(code);
      else setError(getErrorMessage(err) || t.settings.deleteFailed);
      setSubmitting(false);
    }
  };

  return (
    <div
      className="card"
      style={{ padding: '24px', borderColor: 'rgba(var(--danger-rgb), 0.35)' }}
    >
      <h2 className="font-bold text-sm mb-1" style={{ color: 'var(--danger)' }}>
        {t.settings.dangerZone}
      </h2>
      <p className="text-xs mb-4" style={{ color: 'var(--muted)' }}>
        {t.settings.dangerZoneSub}
      </p>

      {!open ? (
        <Button variant="danger" onClick={() => setOpen(true)}>
          {t.settings.deleteSubmit}
        </Button>
      ) : (
        <form onSubmit={handleDelete} className="space-y-4">
          <div
            className="rounded-xl px-4 py-3"
            style={{
              background: 'var(--danger-light)',
              border: '1px solid rgba(var(--danger-rgb), 0.35)',
            }}
          >
            <p className="font-semibold text-xs mb-1" style={{ color: 'var(--danger)' }}>
              {t.settings.deleteWarningTitle}
            </p>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--danger)', opacity: 0.85 }}>
              {t.settings.deleteWarningBody}
            </p>
          </div>

          <div
            className="rounded-xl px-4 py-3"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
          >
            <p className="font-semibold text-xs mb-1" style={{ color: 'var(--foreground)' }}>
              {t.settings.deleteKeepsTitle}
            </p>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--muted)' }}>
              {t.settings.deleteKeepsBody}
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--foreground)' }}>
              {t.settings.deletePromptType}
            </label>
            <input
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
              placeholder={t.settings.deletePromptToken}
              autoComplete="off"
              className="input"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1.5" style={{ color: 'var(--foreground)' }}>
              {t.settings.deletePasswordLabel}
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              className="input"
            />
          </div>

          {error && (
            <p className="text-xs" style={{ color: 'var(--danger)' }}>
              {error}
            </p>
          )}

          {blocker && (
            <div
              className="rounded-xl px-4 py-3"
              style={{
                background: 'var(--warning-light)',
                border: '1px solid rgba(var(--warning-rgb), 0.35)',
              }}
            >
              <p className="font-semibold text-xs mb-1" style={{ color: 'var(--warning)' }}>
                {t.shops.deleteBlockedTitle}
              </p>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--foreground)' }}>
                {blockerText[blocker]}
              </p>
              {blocker === 'OWNS_BUSINESS' && (
                <Link
                  href="/settings/business"
                  className="btn btn-secondary mt-3 inline-flex"
                  style={{ fontSize: '12px', padding: '5px 12px' }}
                >
                  {t.shops.deleteBlockedGoTransfer} →
                </Link>
              )}
            </div>
          )}

          <div className="flex gap-2">
            <Button variant="danger"
              type="submit"
              disabled={!canSubmit}
              style={{ opacity: canSubmit ? 1 : 0.5 }}
            >
              {submitting ? t.settings.deleting : t.settings.deleteSubmit}
            </Button>
            <Button variant="secondary"
              type="button"
              onClick={() => { setOpen(false); setConfirmation(''); setPassword(''); setError(''); }}
            >
              {t.common.cancel}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
