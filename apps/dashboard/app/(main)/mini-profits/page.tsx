'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { miniProfitsApi, type MiniProfitSummary } from '../../../lib/api';
import { formatDate, getErrorMessage } from '../../../lib/utils';
import { useT } from '../../../lib/i18n';
import { KpiCard } from '../../../components/ui/KpiCard';
import { useOwnerOnlyPage } from '../../../hooks/use-owner-only';
import { Button } from '../../../components/ui/Button';
import { useToast } from '../../../components/ui/Toast';

const QK_MINI_PROFITS = ['mini-profits'] as const;

/** FC as whole francs, like cash in the till. */
const fc = (v: string | number): string =>
  new Intl.NumberFormat('fr-CD', { maximumFractionDigits: 0 }).format(Math.round(Number(v) || 0)) + ' FC';

/**
 * The "Mini profits" drawer: the profit minis hand over with their handovers
 * (after their expenses), from handovers approved since the drawer existed.
 * Withdrawn separately from owner withdrawals; not part of business cash.
 */
export default function MiniProfitsPage() {
  const t = useT();
  const p = t.miniProfits;
  const isOwner = useOwnerOnlyPage();
  const qc = useQueryClient();
  const toast = useToast();
  const [currency, setCurrency] = useState<'FC' | 'USD'>('FC');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [openMini, setOpenMini] = useState<string | null>(null);
  /** Show one employee's profit only ('' = everyone). */
  const [who, setWho] = useState('');
  /** Right panel: profit per mini, or the drawer's withdrawal history. */
  const [panel, setPanel] = useState<'minis' | 'withdrawals'>('minis');

  const { data, isLoading } = useQuery<MiniProfitSummary>({
    queryKey: QK_MINI_PROFITS,
    queryFn: miniProfitsApi.summary,
    enabled: isOwner,
  });
  const rate = Number(data?.usdToFcRate) || 0;
  const usd = (v: string | number): string => (rate > 0 ? `$${(Number(v) / rate).toFixed(2)}` : '—');
  const rateLine =
    rate > 0
      ? (data?.rateKind === 'market' ? p.rateMarket : p.rateSystem)(rate.toLocaleString('fr-CD'))
      : p.noRate;
  const minis = (data?.minis ?? []).filter((m) => !who || m.miniId === who);
  const picked = who ? minis[0] : undefined;

  const withdraw = useMutation({
    mutationFn: () => miniProfitsApi.withdraw({ currency, amount: amount.trim(), ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: QK_MINI_PROFITS });
      setAmount('');
      setNote('');
      toast({ variant: 'success', title: p.withdrawnToast });
    },
    onError: (err) => toast({ variant: 'error', title: t.toasts.errorTitle, description: getErrorMessage(err) }),
  });

  if (!isOwner) return null;
  const typedFc = currency === 'USD' ? (Number(amount) || 0) * rate : Number(amount) || 0;
  const over = data ? typedFc > Number(data.balanceFc) : false;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{p.title}</h1>
          <p className="page-sub">{p.sub}</p>
        </div>
      </div>

      <div className="page-content space-y-6">
        <p className="text-xs -mb-3" style={{ color: 'var(--muted)' }}>{rateLine}</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <KpiCard label={p.collected} value={fc(data?.collectedFc ?? 0)} sub={usd(data?.collectedFc ?? 0)} icon="🪙" color="primary" loading={isLoading} />
          <KpiCard label={p.withdrawn} value={fc(data?.withdrawnFc ?? 0)} sub={usd(data?.withdrawnFc ?? 0)} icon="💸" color="warning" loading={isLoading} />
          <KpiCard label={p.balance} value={fc(data?.balanceFc ?? 0)} sub={usd(data?.balanceFc ?? 0)} icon="💰" color="success" loading={isLoading} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Withdraw + history */}
          <div className="space-y-4">
            <form
              className="card space-y-3"
              style={{ padding: 24 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (Number(amount) > 0 && !over) withdraw.mutate();
              }}
            >
              <h2 className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>{p.withdrawTitle}</h2>
              <div className="flex gap-1.5">
                {(['FC', 'USD'] as const).map((c) => (
                  <Button key={c} variant="pill" active={currency === c} type="button" onClick={() => setCurrency(c)}>
                    {c}
                  </Button>
                ))}
              </div>
              <input
                className="input"
                inputMode="decimal"
                placeholder={currency === 'FC' ? '0 FC' : '$0.00'}
                value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
              />
              {currency === 'USD' && Number(amount) > 0 && (
                <p className="text-xs" style={{ color: 'var(--muted)' }}>
                  = {fc(typedFc)} · {rateLine}
                </p>
              )}
              {over && <p className="text-xs" style={{ color: 'var(--danger)' }}>{p.overBalance(fc(data!.balanceFc))}</p>}
              <input className="input" placeholder={p.notePlaceholder} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
              <Button variant="primary" type="submit" disabled={!(Number(amount) > 0) || over || withdraw.isPending} className="w-full">
                {withdraw.isPending ? p.withdrawing : p.withdraw}
              </Button>
            </form>

          </div>

          {/* Per mini, with their handovers */}
          <div className="lg:col-span-2 card" style={{ padding: 0, overflow: 'hidden' }}>
            <div className="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
              <div className="flex gap-1.5">
                <Button variant="pill" active={panel === 'minis'} onClick={() => setPanel('minis')}>{p.byMini}</Button>
                <Button variant="pill" active={panel === 'withdrawals'} onClick={() => setPanel('withdrawals')}>
                  {p.history} ({data?.withdrawals.length ?? 0})
                </Button>
              </div>
              {/* Filter by employee username */}
              {panel === 'minis' && (
              <select
                className="input"
                style={{ width: 'auto', minWidth: 200 }}
                value={who}
                onChange={(e) => {
                  setWho(e.target.value);
                  setOpenMini(e.target.value || null);
                }}
                aria-label={p.filterLabel}
              >
                <option value="">{p.allEmployees}</option>
                {(data?.minis ?? []).map((m) => (
                  <option key={m.miniId} value={m.miniId}>
                    @{m.username}{m.name ? ` — ${m.name}` : ''}
                  </option>
                ))}
              </select>
              )}
            </div>
            {panel === 'withdrawals' ? (
              (data?.withdrawals ?? []).length === 0 ? (
                <p className="px-5 py-4 text-sm" style={{ color: 'var(--muted)' }}>{p.noWithdrawals}</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr style={{ color: 'var(--muted)', borderBottom: '1px solid var(--border)' }}>
                        <th className="text-left text-[11px] font-semibold uppercase tracking-wide py-2 px-5">{p.colWhen}</th>
                        <th className="text-left text-[11px] font-semibold uppercase tracking-wide py-2 px-2">{p.colBy}</th>
                        <th className="text-left text-[11px] font-semibold uppercase tracking-wide py-2 px-2">{p.colNote}</th>
                        <th className="text-right text-[11px] font-semibold uppercase tracking-wide py-2 px-5">{p.colAmount}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data!.withdrawals.map((w) => (
                        <tr key={w.id} style={{ borderBottom: '1px solid var(--border)' }}>
                          <td className="py-2.5 px-5 whitespace-nowrap" style={{ color: 'var(--foreground)' }}>
                            {new Date(w.createdAt).toLocaleString('fr-CD', { dateStyle: 'medium', timeStyle: 'short' })}
                          </td>
                          <td className="py-2.5 px-2" style={{ color: 'var(--foreground)' }}>
                            {w.actor ? `@${w.actor.username}` : '—'}
                          </td>
                          <td className="py-2.5 px-2" style={{ color: 'var(--muted)' }}>{w.note ?? '—'}</td>
                          <td className="py-2.5 px-5 text-right whitespace-nowrap">
                            <div className="font-semibold" style={{ color: 'var(--danger)' }}>− {fc(w.amountFc)}</div>
                            {w.currency === 'USD' && (
                              <div className="text-xs" style={{ color: 'var(--muted)' }}>
                                ${Number(w.amount).toFixed(2)}
                                {w.usdToFcRate ? ` · ${Number(w.usdToFcRate).toLocaleString('fr-CD')} FC/$` : ''}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : (
            <>
            {picked && (
              <div
                className="mx-5 my-3 rounded-xl px-4 py-3"
                style={{
                  background: 'color-mix(in srgb, var(--success) 10%, var(--card))',
                  border: '1px solid color-mix(in srgb, var(--success) 40%, transparent)',
                }}
              >
                <div className="text-xs" style={{ color: 'var(--muted)' }}>{p.broughtIn(`@${picked.username}`)}</div>
                <div className="text-xl font-bold" style={{ color: 'var(--success)' }}>{fc(picked.totalFc)}</div>
                <div className="text-sm" style={{ color: 'var(--foreground)' }}>
                  {usd(picked.totalFc)} <span className="text-xs" style={{ color: 'var(--muted)' }}>· {rateLine}</span>
                </div>
                <div className="text-xs mt-1" style={{ color: 'var(--muted)' }}>{p.handovers(picked.handovers.length)}</div>
              </div>
            )}
            {minis.length === 0 ? (
              <p className="px-5 py-4 text-sm" style={{ color: 'var(--muted)' }}>{p.noProfits}</p>
            ) : (
              minis.map((m) => (
                <div key={m.miniId} className="border-b" style={{ borderColor: 'var(--border)' }}>
                  <button
                    type="button"
                    className="w-full px-5 py-3 flex justify-between items-center text-left"
                    onClick={() => setOpenMini(openMini === m.miniId ? null : m.miniId)}
                    aria-expanded={openMini === m.miniId}
                  >
                    <span>
                      <span className="font-medium" style={{ color: 'var(--foreground)' }}>{m.name || `@${m.username}`}</span>
                      <span className="text-xs ml-2" style={{ color: 'var(--muted)' }}>{p.handovers(m.handovers.length)}</span>
                    </span>
                    <span className="text-right">
                      <span className="font-semibold" style={{ color: 'var(--success)' }}>{fc(m.totalFc)}</span>
                      <span className="text-xs ml-2" style={{ color: 'var(--muted)' }}>{usd(m.totalFc)} {openMini === m.miniId ? '▴' : '▾'}</span>
                    </span>
                  </button>
                  {openMini === m.miniId && (
                    <div className="px-5 pb-3">
                      {m.handovers.map((h) => (
                        <div key={h.id} className="flex justify-between text-sm py-1.5 border-t" style={{ borderColor: 'var(--border-subtle, var(--border))' }}>
                          <span style={{ color: 'var(--muted)' }}>{formatDate(h.approvedAt)}</span>
                          <span style={{ color: 'var(--foreground)' }}>
                            {fc(h.profitFc)} <span className="text-xs" style={{ color: 'var(--muted)' }}>· {usd(h.profitFc)}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
            </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
