import { Button as AffectButton } from '../../affectui/Button.tsx'
import * as React from 'react';
import { useId, type ButtonHTMLAttributes, type ReactNode } from 'react';

type Props = {
  /** `ghost` is the quiet one: no fill until hovered, but with the same height and padding as the others (for «ویرایش», «جزئیات بیشتر»). */
  variant?: 'primary' | 'soft' | 'ghost' | 'plain';
  /** Plain actions keep the layout of their containing menu, row or toolbar. */
  buttonRef?: React.Ref<HTMLButtonElement>;
  /** Shows a small spinner and blocks presses (use while a request is running). */
  loading?: boolean;
  /** Why the button is off: a short line under it, shown only while it is disabled. */
  reason?: ReactNode;
} & ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({ variant = 'soft', loading, disabled, reason, className, type = 'button', buttonRef, children, ...rest }: Props) {
  const off = !!(disabled || loading);
  const cls = variant === 'plain' ? className : ['btn', variant === 'primary' ? 'btn-primary' : variant === 'ghost' ? 'btn-ghost' : '', className ?? ''].filter(Boolean).join(' ');
  const showReason = !!reason && !!disabled && !loading;
  if (variant !== 'plain' && typeof children === 'string' && !showReason && !buttonRef) {
    return <AffectButton {...rest} type={type} className={cls} disabled={off} loading={loading}
      data-oa-action={variant} size={className?.split(" ").includes("sm") ? "sm" : "md"}
      variant={variant === "soft" ? "secondary" : variant}>{children}</AffectButton>
  }
  const btn = (uid?: string) => (
    <button
      type={type} className={cls} disabled={off} aria-busy={loading || undefined} data-loading={loading || undefined}
      data-oa-action={variant} ref={buttonRef}
      aria-describedby={showReason ? uid : undefined} {...rest}
    >{children}</button>
  );
  if (!showReason) return btn();
  return <WithReason render={btn} reason={reason} />;
}

function WithReason({ render, reason }: { render: (uid: string) => ReactNode; reason: ReactNode }) {
  const uid = useId();
  return (
    <span className="btn-wrap">
      {render(uid)}
      <small id={uid} className="btn-reason">{reason}</small>
    </span>
  );
}
