import * as React from 'react';
import type { ReactNode } from 'react';

/**
 * An on/off switch with a label and an optional line of explanation. The whole row is the button.
 * `prominent` makes it a big tinted card (for the one switch that matters most); `compact` a small pill for a
 * header or a menu (label + track, no hint). The on colour can be set with `--sw-on`. Styles in src/styles/choice.css.
 */
export function Switch({ label, hint, checked, onChange, prominent, compact, disabled, icon, id, className, title, trackOnly, trackProps }: {
  label: ReactNode;
  title?: string;
  trackOnly?: boolean;
  trackProps?: React.HTMLAttributes<HTMLButtonElement>;
  hint?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  prominent?: boolean;
  compact?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <button
      {...trackProps}
      id={id} type="button" role="switch" title={title}
      aria-label={trackOnly && typeof label === 'string' ? label : undefined}
      aria-checked={checked} disabled={disabled} onClick={() => !disabled && onChange(!checked)}
      className={['sw', prominent ? 'sw-big' : '', compact ? 'sw-sm' : '', className ?? ''].filter(Boolean).join(' ')}
    >
      {icon ? <span className="sw-ic" aria-hidden="true">{icon}</span> : null}
      {!trackOnly && <span className="sw-text">
        <span className="sw-label">{label}</span>
        {hint && !compact ? <span className="sw-hint">{hint}</span> : null}
      </span>}
      <span className="sw-track" aria-hidden="true"><span className="sw-knob" /></span>
    </button>
  );
}
