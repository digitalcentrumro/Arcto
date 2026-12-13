import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Icon } from './Icon';
import { cx } from './cx';

/**
 * Pages for every list of a user's records (owner, 7 Dec 2026: "pagination across all, never more than 10 per page,
 * rest paginated"). `usePaged` slices a list; `Pagination` is the control under it: ‹ 1 2 … 9 › and "11–20 of 47".
 * Nothing shows while everything fits on one page.
 *
 *   const paged = usePaged(trades);
 *   {paged.items.map(...)}
 *   <Pagination {...paged.control} label="Closed trades pages" />
 */
export const PAGE_SIZE = 10;

export type Paged<T> = {
  /** This page's items. */
  items: T[];
  page: number;
  pages: number;
  setPage: (page: number) => void;
  /** Spread onto <Pagination>. */
  control: { page: number; pages: number; total: number; pageSize: number; onPage: (page: number) => void };
};

/**
 * One page of `list` (0-based `page`). Back to the first page when `resetKey` changes (a new filter or sort); a page
 * past the end (the list shrank) falls back to the last one.
 */
export function usePaged<T>(list: readonly T[], options: { pageSize?: number; resetKey?: unknown } = {}): Paged<T> {
  const pageSize = options.pageSize ?? PAGE_SIZE;
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [options.resetKey]);
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const current = Math.min(page, pages - 1);
  const items = useMemo(() => list.slice(current * pageSize, (current + 1) * pageSize), [list, current, pageSize]);
  return { items, page: current, pages, setPage, control: { page: current, pages, total: list.length, pageSize, onPage: setPage } };
}

/** Page numbers to show: all when few; else the first, the last, and the current one with its neighbours, gaps as null. */
export function pageList(page: number, pages: number): Array<number | null> {
  if (pages <= 7) return Array.from({ length: pages }, (_, index) => index);
  const keep = new Set([0, pages - 1, page - 1, page, page + 1].filter((n) => n >= 0 && n < pages));
  if (page <= 2) [1, 2, 3].forEach((n) => keep.add(n));
  if (page >= pages - 3) [pages - 4, pages - 3, pages - 2].forEach((n) => keep.add(n));
  const sorted = [...keep].sort((a, b) => a - b);
  const out: Array<number | null> = [];
  sorted.forEach((n, index) => { if (index > 0 && n - sorted[index - 1] > 1) out.push(null); out.push(n); });
  return out;
}

export function Pagination({ page, pages, total, pageSize = PAGE_SIZE, onPage, label = 'Pages', className }: {
  page: number; pages: number; total: number; pageSize?: number; onPage: (page: number) => void; label?: string; className?: string;
}) {
  if (pages <= 1) return null;
  const from = page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  const go = (next: number) => onPage(Math.max(0, Math.min(pages - 1, next)));
  return (
    <nav className={cx('ui-pages', className)} aria-label={label}>
      <span className="ui-pages-count num" aria-live="polite">{from}–{to} of {total}</span>
      <span className="ui-pages-track">
        <button type="button" className="ui-pages-step" aria-label="Previous page" disabled={page === 0} onClick={() => go(page - 1)}>
          <Icon icon={ChevronLeft} size="sm" />
        </button>
        {pageList(page, pages).map((n, index) => (n == null
          ? <span key={`gap-${index}`} className="ui-pages-gap" aria-hidden="true">…</span>
          : (
            <button key={n} type="button" className={cx('ui-pages-num num', n === page && 'is-on')} aria-label={`Page ${n + 1}`}
              aria-current={n === page ? 'page' : undefined} onClick={() => go(n)}>
              {n + 1}
            </button>
          )))}
        <button type="button" className="ui-pages-step" aria-label="Next page" disabled={page >= pages - 1} onClick={() => go(page + 1)}>
          <Icon icon={ChevronRight} size="sm" />
        </button>
      </span>
    </nav>
  );
}
