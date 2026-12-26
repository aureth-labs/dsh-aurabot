import * as React from 'react';
import type { JSX, ReactNode } from 'react';

/**
 * The printable certificate sheet: landscape (about 1.414:1) on the panel surface.
 * Top row: brand at the start, heading as a small tag at the end. Middle: an optional lead line,
 * the name very large with a highlighter stroke under it, then one line, with the cover large at the end side. Bottom row: the
 * course title, and the date and code each with a small caption. On screen a soft glow made from the
 * cover sits in one corner; on paper it is plain white and black.
 */
export function Certificate({
  heading, name, line, date, code, brand, cover, lead, course, dateLabel, codeLabel, className,
}: {
  /** «گواهی پایان دوره» */
  heading: ReactNode;
  name: ReactNode;
  line: ReactNode;
  date: ReactNode;
  code: ReactNode;
  brand: ReactNode;
  cover?: { src: string; srcSet?: string; alt: string };
  /** Small line above the name, for example «این گواهی به». */
  lead?: ReactNode;
  /** Shown next to the cover: course title and a small detail line. */
  course?: { title: ReactNode; detail?: ReactNode };
  /** Captions over the date and the code, for example «تاریخ صدور» and «کد گواهی». */
  dateLabel?: ReactNode;
  codeLabel?: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div className={['crt', className ?? ''].filter(Boolean).join(' ')}>
      {cover ? <img className="crt-glow" src={cover.src} alt="" aria-hidden="true" /> : null}
      <div className="crt-top">
        <div className="crt-brand">{brand}</div>
        <p className="crt-heading">{heading}</p>
      </div>
      <div className="crt-main" data-cover={cover ? '' : undefined}>
        <div className="crt-core">
          {lead != null ? <p className="crt-lead">{lead}</p> : null}
          <p className="crt-name"><span className="crt-mark">{name}</span></p>
          <p className="crt-line">{line}</p>
        </div>
        {cover ? <img className="crt-cover" src={cover.src} srcSet={cover.srcSet} sizes="(max-width: 600px) 60vw, 340px" alt={cover.alt} /> : null}
      </div>
      <div className="crt-foot">
        <div className="crt-course">
          {course ? (
            <span className="crt-course-text">
              <span className="crt-course-title">{course.title}</span>
              {course.detail != null ? <span className="crt-course-detail">{course.detail}</span> : null}
            </span>
          ) : null}
        </div>
        <div className="crt-meta">
          <span className="crt-fact">
            {dateLabel != null ? <span className="crt-caption">{dateLabel}</span> : null}
            <span className="crt-date">{date}</span>
          </span>
          <span className="crt-fact">
            {codeLabel != null ? <span className="crt-caption">{codeLabel}</span> : null}
            <bdi className="crt-code" dir="ltr">{code}</bdi>
          </span>
        </div>
      </div>
    </div>
  );
}
