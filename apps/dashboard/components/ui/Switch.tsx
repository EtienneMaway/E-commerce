'use client';

interface Props {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Read by screen readers when there is no visible label wrapping it. */
  'aria-label'?: string;
  disabled?: boolean;
}

/** The dashboard's on/off switch (`.toggle-switch` in app/globals.css). */
export function Switch({ checked, onChange, disabled, ...aria }: Props) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={aria['aria-label']}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="toggle-switch"
      data-on={checked || undefined}
    >
      <span className="toggle-thumb" />
    </button>
  );
}
