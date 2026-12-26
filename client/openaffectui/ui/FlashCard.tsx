import * as React from 'react';
import type { JSX, ReactNode } from 'react';

/**
 * One study card that flips. Controlled: the page owns `flipped` and draws its own buttons below.
 * Front is a light sheet, back is the ink side (primary fill), so the flip reads at a glance.
 * Both faces sit in one grid cell, so the card keeps the taller face's height; the hidden face is inert.
 * `stack` draws up to two cards peeking under it (the rest of the deck).
 */
export function FlashCard({ front, back, flipped = false, onFlip, label, frontTag, backTag, hint, stack = 0, className, inline }: {
  front: ReactNode;
  back?: ReactNode;
  flipped?: boolean;
  inline?: boolean;
  onFlip?: () => void;
  /** Small counter line on top, for example «۳ از ۱۰». */
  label?: ReactNode;
  /** Small tag at the top of each face, for example «سؤال» and «جواب». */
  frontTag?: ReactNode;
  backTag?: ReactNode;
  /** Quiet line at the bottom of the front face, for example «بزن تا جواب را ببینی». */
  hint?: ReactNode;
  /** Cards left under this one: 0, 1 or 2+ (drawn as at most two edges). */
  stack?: number;
  className?: string;
}): JSX.Element {
  const cls = ['fc', className ?? ''].filter(Boolean).join(' ');
  const depth = Math.max(0, Math.min(2, Math.floor(stack)));
  const body = (
    <>
      {label != null ? <span className="fc-label">{label}</span> : null}
      <span className="fc-stage" data-stack={depth || undefined}>
        <span className="fc-inner">
          <span className="fc-face" data-side="front" aria-hidden={flipped ? true : undefined} inert={flipped}>
            {frontTag != null ? <span className="fc-tag">{frontTag}</span> : <span />}
            <span className="fc-body">{front}</span>
            {hint != null ? <span className="fc-hint">{hint}</span> : <span />}
          </span>
          {back != null && <span className="fc-face" data-side="back" aria-hidden={!flipped ? true : undefined} inert={!flipped}>
            {backTag != null ? <span className="fc-tag">{backTag}</span> : <span />}
            <span className="fc-body">{back}</span>
            <span />
          </span>}
        </span>
      </span>
    </>
  );

  if (inline) return <span className={cls} data-flipped={flipped || undefined}>{body}</span>;
  if (!onFlip) {
    return <div className={cls} data-flipped={flipped || undefined}>{body}</div>;
  }
  return (
    <button type="button" className={cls} data-flipped={flipped || undefined} aria-pressed={flipped} onClick={onFlip}>
      {body}
    </button>
  );
}
