import * as React from 'react';
import type { JSX } from 'react';

/**
 * A strip of short bars, one per question: the current one is long and dark, answered ones are filled,
 * the rest are faint. With `onPick` each bar is a button that jumps to its question.
 */
export function QuestionDots({ count, current, done, onPick, label, className }: {
  count: number;
  /** Zero-based index of the question on screen. */
  current: number;
  /** Which questions have an answer (by index). */
  done: (index: number) => boolean;
  onPick?: (index: number) => void;
  /** Accessible name of one bar, for example `سؤال ۳، جواب داده شده`. */
  label: (index: number) => string;
  className?: string;
}): JSX.Element {
  return (
    <nav className={['qd', className ?? ''].filter(Boolean).join(' ')} aria-label="سؤال‌ها">
      {Array.from({ length: count }, (_, i) => {
        const state = i === current ? 'current' : done(i) ? 'done' : 'todo';
        return onPick ? (
          <button key={i} type="button" className="qd-dot" data-state={state} aria-label={label(i)}
            aria-current={i === current ? 'step' : undefined} onClick={() => onPick(i)} />
        ) : (
          <span key={i} className="qd-dot" data-state={state} role="img" aria-label={label(i)} />
        );
      })}
    </nav>
  );
}
