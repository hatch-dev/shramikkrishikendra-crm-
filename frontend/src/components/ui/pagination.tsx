import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { num } from '@/lib/format';

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  onPageSize,
  label,
  sizes = [10, 25, 50, 100],
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (p: number) => void;
  onPageSize?: (n: number) => void;
  label?: string;
  sizes?: number[];
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const list: (number | '…')[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1 || (page <= 3 && p <= 3)) list.push(p);
    else if (list[list.length - 1] !== '…') list.push('…');
  }
  const btn = 'inline-flex h-8 min-w-8 items-center justify-center rounded-[var(--radius-control)] border px-2 text-[13px]';
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1 py-3 text-[13px] text-muted">
      <span>
        Showing {num(from)}–{num(to)} of {num(total)}
        {label ? ` · ${label}` : ''}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">
        {onPageSize && (
          <label className="mr-2 flex items-center gap-2">
            <span className="sr-only">Rows per page</span>
            <select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))} className="h-8 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px] text-text">
              {sizes.map((s) => (
                <option key={s} value={s}>
                  {s} per page
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="button" aria-label="Previous page" className={cn(btn, 'border-line bg-white text-text disabled:opacity-40')} disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft className="size-4" />
        </button>
        {list.map((p, i) =>
          p === '…' ? (
            <span key={`e${i}`} className="px-1">
              …
            </span>
          ) : (
            <button key={p} type="button" aria-current={p === page ? 'page' : undefined} onClick={() => onPage(p)} className={cn(btn, p === page ? 'border-brand bg-brand-tint font-semibold text-text' : 'border-line bg-white text-text hover:bg-canvas')}>
              {p}
            </button>
          ),
        )}
        <button type="button" aria-label="Next page" className={cn(btn, 'border-line bg-white text-text disabled:opacity-40')} disabled={page >= pages} onClick={() => onPage(page + 1)}>
          <ChevronRight className="size-4" />
        </button>
      </div>
    </div>
  );
}
