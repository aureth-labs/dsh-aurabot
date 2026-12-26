import * as React from 'react';
import type { ElementType, ImgHTMLAttributes } from 'react';
import { Headphones } from '../icons';
import { Meter } from './Meter';
import { Chip } from './Chip';

export function CoverCard({ href, prefetch, cover, coverSources, title, host, episodes, duration, badge, caption, progress, as: Link = 'a' }: {
  href?: string;
  cover: string;
  coverSources?: Pick<ImgHTMLAttributes<HTMLImageElement>, 'srcSet' | 'sizes'>;
  title: string;
  host?: string;
  episodes: number;
  duration: string;
  badge?: string;
  caption?: string;
  progress?: number;
  as?: ElementType;
  prefetch?: boolean;
}) {
  const Card = href ? Link : 'div';
  return (
    <Card className="cover-card" href={href} prefetch={prefetch}>
      <div className="cover-card-cover">
        <span className="cover-card-art">
          <img src={cover} alt="" width={400} height={400} loading="lazy" {...coverSources} />
          {badge && <Chip className="cover-card-badge">{badge}</Chip>}
          <span className="cover-card-audio" aria-hidden="true"><Headphones size={16} /></span>
        </span>
        {progress !== undefined && <Meter value={Math.round(100 * Math.min(1, Math.max(0, progress)))} max={100} label="پیشرفت شنیدن" />}
      </div>
      <span className="cover-card-title" title={title}>{title}</span>
      {host ? <span className="cover-card-host">{host}</span> : null}
      <span className="cover-card-meta">{caption ?? `${episodes.toLocaleString('fa-IR')} قسمت · ${duration}`}</span>
    </Card>
  );
}
