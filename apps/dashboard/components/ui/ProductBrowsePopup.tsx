'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../../lib/i18n';
import { Button } from './Button';

const PAGE_SIZE = 10;

export interface BrowseItem {
  /** Unique key, returned by `onPick`. */
  readonly key: string;
  /** Shown as the row title (and searched). */
  readonly label: string;
  /** Right-aligned detail, e.g. "615 in stock · $0.12". */
  readonly meta?: string;
}

interface Props {
  readonly title: string;
  readonly items: readonly BrowseItem[];
  readonly onPick: (key: string) => void;
  readonly onClose: () => void;
  /** Shown when `items` is empty. */
  readonly emptyText: string;
}

/**
 * Browse every product and pick ONE — search + pages of 10, opened on top of a
 * form. Picking a row calls `onPick` and the caller closes the popup. Same look
 * as the branch-transfer chooser, which is the multi-pick version.
 */
export function ProductBrowsePopup({ title, items, onPick, onClose, emptyText }: Props) {
  const t = useT();
  const b = t.productBrowse;
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    searchRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items;
  }, [items, search]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const start = (current - 1) * PAGE_SIZE;
  const slice = filtered.slice(start, start + PAGE_SIZE);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ background: 'rgba(0,0,0,0.45)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl shadow-xl border flex flex-col"
        style={{ background: 'var(--card)', borderColor: 'rgba(127,127,127,0.2)', maxHeight: '85vh' }}
        role="dialog"
        aria-label={title}
      >
        <div className="p-5 pb-3">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold" style={{ color: 'var(--foreground)' }}>{title}</h3>
            <Button variant="icon" onClick={onClose} aria-label={t.common.cancel}>✕</Button>
          </div>
          <input
            ref={searchRef}
            className="input mt-3"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={b.search}
          />
          <p className="mt-2 text-xs" style={{ color: 'var(--muted)' }}>
            {filtered.length > 0 ? b.showing(start + 1, start + slice.length, filtered.length) : ''}
          </p>
        </div>

        <div className="flex-1 overflow-y-auto border-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {items.length === 0 ? (
            <p className="text-sm px-5 py-4" style={{ color: 'var(--muted)' }}>{emptyText}</p>
          ) : slice.length === 0 ? (
            <p className="text-sm px-5 py-4" style={{ color: 'var(--muted)' }}>{b.noMatch}</p>
          ) : (
            slice.map((i) => (
              <Button
                key={i.key}
                variant="plain"
                onClick={() => onPick(i.key)}
                className="w-full flex items-center justify-between gap-3 px-5 py-3 text-left border-b last:border-b-0 hover:bg-[var(--surface)] transition-colors"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <span className="text-sm font-medium capitalize" style={{ color: 'var(--foreground)' }}>{i.label}</span>
                {i.meta && <span className="text-xs tabular-nums shrink-0" style={{ color: 'var(--muted)' }}>{i.meta}</span>}
              </Button>
            ))
          )}
        </div>

        <div className="p-4 flex items-center justify-between gap-2">
          <Button variant="secondary" size="sm" onClick={() => setPage(current - 1)} disabled={current <= 1}>
            ← {b.prev}
          </Button>
          <span className="text-xs tabular-nums" style={{ color: 'var(--muted)' }}>{b.pageOf(current, pages)}</span>
          <Button variant="secondary" size="sm" onClick={() => setPage(current + 1)} disabled={current >= pages}>
            {b.next} →
          </Button>
        </div>
      </div>
    </div>
  );
}
