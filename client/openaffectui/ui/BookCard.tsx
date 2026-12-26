import * as React from 'react';
import type { CSSProperties, ElementType } from 'react';
import { Book } from './Book';
import { Chip } from './Chip';

/**
 * A course shown as a real standing book: a flat 2:3 front cover on a small 3D book with a spine
 * and a page block. Hover (or keyboard focus) turns it toward the reader and opens the cover a
 * little; touch screens show it slightly open. The spine sits on the start side (right in RTL).
 * `book` is the flat front cover only, no background. `tint` colours the stage behind the book.
 */
export function BookCard({ href, prefetch, book, title, host, episodes, duration, badge, caption, tint, as: Link = 'a' }: {
  href?: string;
  book: string;
  title: string;
  host?: string;
  episodes: number;
  duration: string;
  badge?: string;
  caption?: string;
  tint?: string;
  as?: ElementType;
  prefetch?: boolean;
}) {
  const Card = href ? Link : 'div';
  const count = `${episodes.toLocaleString('fa-IR')} قسمت`;
  return (
    <Card className="book-card" href={href} prefetch={prefetch} style={tint ? ({ '--book-tint': tint } as CSSProperties) : undefined}>
      <span className="book-card-stage">
        <Book src={book} tint={tint} />
        <span className="book-card-floor" aria-hidden="true" />
        {badge && <Chip className="book-card-badge">{badge}</Chip>}
      </span>
      <span className="book-card-title" title={title}><bdi>{title}</bdi></span>
      {host ? <span className="book-card-host">{host}</span> : null}
      <span className="book-card-meta">{caption ?? `${count} · ${duration}`}</span>
    </Card>
  );
}
