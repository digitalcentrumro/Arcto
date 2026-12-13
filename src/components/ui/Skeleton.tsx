import type { CSSProperties } from 'react';
import { cx } from './cx';

/**
 * A placeholder while data loads: a calm shimmer in --surface (still with reduced motion). Size it like the thing it
 * stands in for so nothing jumps when the data lands. `lines` draws a paragraph (the last line shorter).
 *
 *   <Skeleton width={120} height={28} />   ·   <Skeleton lines={3} />   ·   <Skeleton shape="circle" width={32} />
 */
export type SkeletonProps = {
  width?: number | string;
  height?: number | string;
  lines?: number;
  shape?: 'block' | 'text' | 'circle';
  className?: string;
  label?: string;
};

const size = (value: number | string | undefined) => (typeof value === 'number' ? `${value}px` : value);

export function Skeleton({ width, height, lines, shape = 'block', className, label = 'Loading' }: SkeletonProps) {
  if (lines && lines > 1) {
    return (
      <span className={cx('ui-skeleton-lines', className)} role="status" aria-label={label} style={{ width: size(width) }}>
        {Array.from({ length: lines }, (_, index) => (
          <span key={index} className="ui-skeleton is-text" aria-hidden="true" style={{ width: index === lines - 1 ? '62%' : '100%' }} />
        ))}
      </span>
    );
  }
  const style: CSSProperties = { width: size(width), height: size(shape === 'circle' ? height ?? width : height) };
  return <span className={cx('ui-skeleton', shape !== 'block' && `is-${shape}`, className)} role="status" aria-label={label} style={style} />;
}
