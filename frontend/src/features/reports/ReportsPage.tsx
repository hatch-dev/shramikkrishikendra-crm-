import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { useRules } from '@/lib/queries';
import { Button, Card, MultiSelect, PageHeader, Select, Tabs, statusLabel } from '@/components/ui';
import { CampaignReport } from './CampaignReport';
import { CustomerReport } from './CustomerReport';
import { SalesReport } from './SalesReport';
import { NO_EXPORT_REASON, RANGE_PRESETS, useReportExport, useReportSearch } from './shared';

interface Facets {
  states: { value: string; count: number }[];
  districts: { state: string | null; value: string; count: number }[];
  sources: { value: string; label: string }[];
}

const dateInput = 'h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px] focus:border-ink focus:outline-none';

export function ReportsPage() {
  const can = useCan();
  const { range, filters, tab, page, pageSize, set } = useReportSearch();
  const rules = useRules();
  const facets = useQuery({ queryKey: ['customer-facets'], queryFn: () => api<Facets>('/customers/facets'), enabled: can(P.CUSTOMERS_VIEW), staleTime: 5 * 60_000 });
  const categories = useQuery({ queryKey: ['product-categories'], queryFn: () => api<{ id: string; name: string; productCount: number }[]>('/products/categories'), enabled: can(P.PRODUCTS_VIEW), staleTime: 5 * 60_000 });
  const exportAll = useReportExport(filters);

  const districtOptions = (facets.data?.districts ?? [])
    .filter((d) => !filters.state.length || (d.state && filters.state.includes(d.state)))
    .reduce<{ value: string; count: number }[]>((acc, d) => {
      const hit = acc.find((a) => a.value.toLowerCase() === d.value.toLowerCase());
      if (hit) hit.count += d.count;
      else acc.push({ value: d.value, count: d.count });
      return acc;
    }, [])
    .sort((a, b) => a.value.localeCompare(b.value));

  const r = rules.data?.reports;
  const statusText = r ? r.salesStatuses.map((s) => statusLabel(s)).join(' + ') : '…';
  const refundText = r ? (r.refundMode === 'REFUND_MONTH' ? 'refunds deducted in the refund month' : 'refunds deducted from the original order’s month') : '';

  return (
    <div>
      <PageHeader
        title="Reports"
        subtitle="Customer, sales and campaign reports. Exports respect your role’s permissions."
        actions={
          <Button onClick={() => exportAll.mutate({ report: 'all', format: 'XLSX' })} loading={exportAll.isPending} disabledReason={can(P.DATA_EXPORT) ? undefined : NO_EXPORT_REASON}>
            <Download />
            Export all as Excel
          </Button>
        }
      />
      <Tabs
        className="mb-4"
        value={tab}
        onChange={(v) => set({ tab: v === 'customer' ? undefined : v }, false)}
        items={[
          { value: 'customer', label: 'Customer' },
          { value: 'sales', label: 'Sales' },
          { value: 'campaign', label: 'Campaign' },
        ]}
      />

      <Card className="mb-5 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Date range" value={range} onChange={(e) => set({ range: e.target.value === '12m' ? undefined : e.target.value, from: e.target.value === 'custom' ? filters.from : undefined, to: e.target.value === 'custom' ? filters.to : undefined })} className="w-48">
            {RANGE_PRESETS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
          {range === 'custom' ? (
            <span className="flex items-center gap-1.5">
              <input type="date" aria-label="From date" className={dateInput} value={filters.from} max={filters.to} onChange={(e) => e.target.value && set({ from: e.target.value })} />
              <span className="text-muted">–</span>
              <input type="date" aria-label="To date" className={dateInput} value={filters.to} min={filters.from} onChange={(e) => e.target.value && set({ to: e.target.value })} />
            </span>
          ) : (
            <span className="text-[13px] text-muted">
              {formatDay(filters.from)} – {formatDay(filters.to)}
            </span>
          )}
          <MultiSelect label="State" placeholder="All" options={(facets.data?.states ?? []).map((s) => ({ value: s.value, count: s.count }))} value={filters.state} onChange={(v) => set({ state: v, district: undefined })} />
          <MultiSelect label="District" placeholder="All" options={districtOptions} value={filters.district} onChange={(v) => set({ district: v })} />
          <MultiSelect label="Category" placeholder="All" options={(categories.data ?? []).map((c) => ({ value: c.name, count: c.productCount }))} value={filters.category} onChange={(v) => set({ category: v })} />
          <MultiSelect label="Source" placeholder="All" searchable={false} options={(facets.data?.sources ?? []).map((s) => ({ value: s.value, label: s.label }))} value={filters.source} onChange={(v) => set({ source: v })} />
          {(filters.state.length || filters.district.length || filters.category.length || filters.source.length) > 0 && (
            <button type="button" className="link ml-1 text-[13px]" onClick={() => set({ state: undefined, district: undefined, category: undefined, source: undefined })}>
              Clear filters
            </button>
          )}
        </div>
        <p className="mt-2 text-right text-[12.5px] text-muted">
          Sales use statuses {statusText}
          {refundText && `, ${refundText}`}
          {can(P.SETTINGS_MANAGE) && (
            <>
              {' · '}
              <Link to="/settings" search={{ section: 'reports' } as never} className="link">
                Change in Settings
              </Link>
            </>
          )}
        </p>
      </Card>

      {tab === 'customer' && <CustomerReport filters={filters} page={page} pageSize={pageSize} onPage={(p) => set(p, false)} />}
      {tab === 'sales' && <SalesReport filters={filters} />}
      {tab === 'campaign' && <CampaignReport filters={filters} />}
    </div>
  );
}

function formatDay(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][(m ?? 1) - 1]} ${y}`;
}
