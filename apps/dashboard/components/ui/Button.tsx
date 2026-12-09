'use client';

import { forwardRef, type ButtonHTMLAttributes, type PointerEvent, type ReactNode } from 'react';

/**
 * The dashboard's one button. Every clickable button should be this component
 * so they all share the same cursor, hover/press feedback, focus ring, disabled
 * state and sizing — restyle it through `variant`/`size`, not ad-hoc classes.
 *
 * Variants (CSS lives in app/globals.css next to `.btn`):
 *  - primary   — the main action of a screen or dialog
 *  - secondary — bordered, neutral (Cancel, Back, secondary actions)
 *  - ghost     — no chrome until hover (low-emphasis actions, toolbar items)
 *  - danger    — destructive or refusing actions (Delete, Reject, Cancel request)
 *  - success   — confirming/approving actions (Approve, Confirm payment)
 *  - link      — inline text action ("Restock instead", "+ Add item")
 *  - pill      — a choice in a set of filters/tabs; pass `active` for the chosen one
 *  - icon      — a square icon-only button (✕ close, ⋯ more); give it `aria-label`
 *  - plain     — no styling of its own, for one-off controls that are styled by
 *                their own classes (e.g. an input-looking picker). Still gets the
 *                shared cursor, focus ring and `type="button"` default.
 */
export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'danger'
  | 'success'
  | 'link'
  | 'pill'
  | 'icon'
  | 'plain';

export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** For `pill` (and any variant used as a toggle): marks the selected option. */
  active?: boolean;
  /** Shows a spinner, disables the button and swaps the label for `loadingText` when given. */
  loading?: boolean;
  loadingText?: ReactNode;
  /** Icon before / after the label. */
  iconLeft?: ReactNode;
  iconRight?: ReactNode;
  /** Stretch to the container's width. */
  fullWidth?: boolean;
  /** Colours a low-chrome button (link, ghost, icon) as destructive — e.g. a red ✕ that removes a row. */
  tone?: 'danger';
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'btn btn-primary',
  secondary: 'btn btn-secondary',
  ghost: 'btn btn-ghost',
  danger: 'btn btn-danger',
  success: 'btn btn-success',
  link: 'btn-link',
  pill: 'pill',
  icon: 'btn btn-ghost btn-icon',
  plain: 'btn-plain',
};

const SIZE_CLASS: Record<ButtonSize, string> = { sm: 'btn-sm', md: '', lg: 'btn-lg' };

/** Variants that get the click ripple — real buttons, not bare text or self-styled controls. */
const RIPPLE: ReadonlySet<ButtonVariant> = new Set(['primary', 'secondary', 'ghost', 'danger', 'success', 'pill', 'icon']);

/**
 * A soft circle that grows from the click point and fades (`.btn-ripple` in
 * globals.css). Plain DOM, no React state: one span is added and removes itself
 * when its animation ends, so a click never re-renders anything. Skipped when
 * the OS asks for reduced motion.
 */
function ripple(e: PointerEvent<HTMLButtonElement>): void {
  if (e.button !== 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const el = e.currentTarget;
  const rect = el.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 2;
  const dot = document.createElement('span');
  dot.className = 'btn-ripple';
  dot.style.width = dot.style.height = `${size}px`;
  dot.style.left = `${e.clientX - rect.left - size / 2}px`;
  dot.style.top = `${e.clientY - rect.top - size / 2}px`;
  dot.addEventListener('animationend', () => dot.remove(), { once: true });
  el.appendChild(dot);
}

/** Sizes only mean something for the boxed `.btn` variants. */
const SIZED: ReadonlySet<ButtonVariant> = new Set(['primary', 'secondary', 'ghost', 'danger', 'success', 'icon']);

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    active = false,
    loading = false,
    loadingText,
    iconLeft,
    iconRight,
    fullWidth = false,
    tone,
    className,
    disabled,
    type = 'button',
    onPointerDown,
    children,
    ...rest
  },
  ref,
) {
  const classes = [
    VARIANT_CLASS[variant],
    SIZED.has(variant) ? SIZE_CLASS[size] : '',
    active ? (variant === 'pill' ? 'active' : 'is-active') : '',
    fullWidth ? 'w-full' : '',
    tone === 'danger' ? 'btn-tone-danger' : '',
    RIPPLE.has(variant) ? 'btn-has-ripple' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-pressed={variant === 'pill' ? active : undefined}
      onPointerDown={(e) => {
        onPointerDown?.(e);
        if (!e.defaultPrevented && RIPPLE.has(variant)) ripple(e);
      }}
      {...rest}
    >
      {loading ? <span className="btn-spinner" aria-hidden /> : iconLeft}
      {loading && loadingText !== undefined ? loadingText : children}
      {!loading && iconRight}
    </button>
  );
});
