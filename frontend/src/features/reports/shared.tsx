import type { ReactNode } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { isoDay } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Button, toast } from '@/components/ui';

export const REPORT_FILTER_KEYS = ['state', 'district', 'category', 'source'] as const;
export type ReportFilterKey = (typeof REPORT_FILTER_KEYS)[number];

export const RANGE_PRESETS = [
  { value: '12m', label: 'Last 12 months' },
  { value: 'fy', label: 'This financial year' },
  { value: 'lastfy', label: 'Last financial year' },
  { value: '90d', label: 'Last 90 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'custom', label: 'Custom range' },
] as const;

/** Resolves a preset (or custom from/to) to yyyy-mm-dd dates, matching the API's default of the last 12 months. */
export function resolveRange(range: string, from?: string, to?: string) {
  const today = new Date();
  const end = isoDay(today);
  const fyStartYear = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
  switch (range) {
    case 'custom':
      return { from: from || isoDay(new Date(today.getFullYear(), today.getMonth() - 11, 1)), to: to || end };
    case 'fy':
      return { from: `${fyStartYear}-04-01`, to: end };
    case 'lastfy':
      return { from: `${fyStartYear - 1}-04-01`, to: `${fyStartYear}-03-31` };
    case '90d':
      return { from: isoDay(new Date(today.getTime() - 89 * 86400000)), to: end };
    case '30d':
      return { from: isoDay(new Date(today.getTime() - 29 * 86400000)), to: end };
    default:
      return { from: isoDay(new Date(today.getFullYear(), today.getMonth() - 11, 1)), to: end };
  }
}

function arr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'number') return [String(v)];
  if (typeof v === 'string' && v) return v.split(',').filter(Boolean);
  return [];
}

export interface ReportFilters {
  from: string;
  to: string;
  state: string[];
  district: string[];
  category: string[];
  source: string[];
}

/** Report filters and the active tab live in the URL, so a report view can be shared or bookmarked. */
export function useReportSearch() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const rawRange = search.range === undefined ? '' : String(search.range);
  const range = RANGE_PRESETS.some((r) => r.value === rawRange) ? rawRange : '12m';
  const str = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : String(v));
  const { from, to } = resolveRange(range, str(search.from), str(search.to));
  const filters: ReportFilters = {
    from,
    to,
    state: arr(search.state),
    district: arr(search.district),
    category: arr(search.category),
    source: arr(search.source),
  };
  const tab = (['customer', 'sales', 'campaign'] as const).find((t) => t === String(search.tab)) ?? 'customer';
  const page = Math.max(1, Number(search.page) || 1);
  const pageSize = [10, 25, 50, 100].includes(Number(search.pageSize)) ? Number(search.pageSize) : 25;

  const set = (patch: Record<string, unknown>, resetPage = true) => {
    const next: Record<string, unknown> = { ...search, ...patch };
    if (resetPage && !('page' in patch)) delete next.page;
    for (const [k, v] of Object.entries(next)) {
      if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) delete next[k];
      else if (Array.isArray(v)) next[k] = v.join(',');
    }
    navigate({ to: '/reports', search: next as never, replace: true });
  };
  return { range, filters, tab, page, pageSize, set, search };
}

/** Query params for the report endpoints (arrays become comma lists). */
export function filterQuery(f: ReportFilters) {
  return { from: f.from, to: f.to, state: f.state, district: f.district, category: f.category, source: f.source };
}

/** Filters for POST /reports/export (empty lists left out). */
export function exportFilters(f: ReportFilters) {
  const out: Record<string, unknown> = { from: f.from, to: f.to };
  for (const k of REPORT_FILTER_KEYS) if (f[k].length) out[k] = f[k];
  return out;
}

export const NO_EXPORT_REASON = 'Your role can view reports but not export them.';

export function useReportExport(filters: ReportFilters) {
  return useMutation({
    mutationFn: (v: { report: string; format: 'CSV' | 'XLSX' }) => api<{ id: string; message: string }>('/reports/export', { body: { report: v.report, format: v.format, filters: exportFilters(filters) } }),
    onSuccess: () => toast.success('Export started. Download it from Import / Export › Exports.'),
    onError: (e) => toast.error(errorMessage(e)),
  });
}

/** CSV and Excel buttons on every report table. */
export function ExportButtons({ report, filters }: { report: string; filters: ReportFilters }) {
  const can = useCan();
  const m = useReportExport(filters);
  const reason = can(P.DATA_EXPORT) ? undefined : NO_EXPORT_REASON;
  const busy = m.isPending ? m.variables?.format : undefined;
  return (
    <>
      <Button size="sm" onClick={() => m.mutate({ report, format: 'CSV' })} loading={busy === 'CSV'} disabled={m.isPending} disabledReason={reason} aria-label={`Export ${report} as CSV`}>
        <Download />
        CSV
      </Button>
      <Button size="sm" onClick={() => m.mutate({ report, format: 'XLSX' })} loading={busy === 'XLSX'} disabled={m.isPending} disabledReason={reason} aria-label={`Export ${report} as Excel`}>
        <Download />
        Excel
      </Button>
    </>
  );
}

export interface Col<T> {
  header: ReactNode;
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
}

/** Compact read-only table used by report sections. */
export function ReportTable<T>({ rows, cols, rowKey, minWidth = 520, empty = 'No data for these filters.' }: { rows: T[]; cols: Col<T>[]; rowKey: (r: T, i: number) => string; minWidth?: number; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-[10px] border border-line">
      <table className="w-full text-[13.5px]" style={{ minWidth }}>
        <thead className="bg-[#fafaf8]">
          <tr className="border-b border-line">
            {cols.map((c, i) => (
              <th key={i} className={cn('th h-10 whitespace-nowrap px-3', c.align === 'right' ? 'text-right' : 'text-left')}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={cols.length} className="px-3 py-8 text-center text-muted">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((r, i) => (
              <tr key={rowKey(r, i)} className="border-b border-line last:border-0">
                {cols.map((c, j) => (
                  <td key={j} className={cn('px-3 py-2.5', c.align === 'right' && 'text-right tabular-nums', c.className)}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

export function SectionHeading({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-3 mt-8 first:mt-0">
      <h2 className="text-[19px] font-bold">{title}</h2>
      <p className="mt-0.5 text-[13.5px] text-muted">{subtitle}</p>
    </div>
  );
}
