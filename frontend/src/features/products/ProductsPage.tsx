import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { CalendarDays, Info } from 'lucide-react';
import { api, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { useSyncStatus } from '@/lib/queries';
import { dateTime, isoDay, money, num } from '@/lib/format';
import { Badge, Banner, Button, DataTable, Dialog, EmptyState, ErrorState, LoadingRows, PageHeader, Pagination, SearchInput, Select } from '@/components/ui';

type Search = Record<string, string | undefined>;

interface ProductRow {
  id: string;
  wooProductId: number;
  name: string;
  sku: string | null;
  type: string | null;
  status: string | null;
  permalink: string | null;
  categories: { id: string; name: string }[];
  variationCount: number;
  priceMin: number | null;
  priceMax: number | null;
  unitsSold: number;
  customers: number;
  sales: number;
  seasons: string[];
  deletedInWoo: boolean;
  syncedAt: string | null;
}

interface ProductFacets {
  categories: { id: string; name: string; productCount: number }[];
  seasons: string[];
  lastProductSyncAt: string | null;
  total: number;
  deletedInWoo: number;
}

interface VariationData {
  product: { id: string; name: string; sku: string | null; deletedInWoo: boolean };
  variations: { id: string; label: string; sku: string | null; price: number | null; unitsSold: number; customers: number; sales: number }[];
  other: { label: string; unitsSold: number; customers: number; sales: number }[];
}

const PERIODS = [
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last 12 months' },
  { value: 'fy', label: 'This financial year' },
  { value: 'all', label: 'All time' },
];

function periodDates(p: string): { from?: string; to?: string } {
  const today = new Date();
  if (p === 'all') return {};
  if (p === 'fy') {
    const y = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
    return { from: `${y}-04-01`, to: isoDay(today) };
  }
  const days = Number(p) || 365;
  return { from: isoDay(new Date(today.getTime() - (days - 1) * 86400000)), to: isoDay(today) };
}

function priceRange(min: number | null, max: number | null) {
  if (min === null && max === null) return '–';
  if (min === null || max === null || Number(min) === Number(max)) return money(min ?? max);
  return `${money(min)}–${num(Number(max))}`;
}

export function ProductsPage() {
  // The router parses numeric URL values (page=2, unmatched=1) as numbers: read everything as strings.
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(
    () => Object.fromEntries(Object.entries(rawSearch).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])) as Search,
    [rawSearch],
  );
  const navigate = useNavigate();
  const can = useCan();
  const sync = useSyncStatus();

  const setSearch = (patch: Search, resetPage = true) =>
    navigate({
      to: '/products',
      search: ((prev: Record<string, unknown>) => {
        const next: Record<string, unknown> = { ...prev, ...patch };
        if (resetPage && !('page' in patch)) delete next.page;
        for (const k of Object.keys(next)) {
          const v = next[k];
          if (v === undefined || v === '') delete next[k];
          // Keep URLs clean: numeric values are stored as numbers (the router would quote numeric strings).
          else if (k !== 'q' && typeof v === 'string' && /^\d+$/.test(v)) next[k] = Number(v);
        }
        return next;
      }) as never,
      replace: true,
    });

  const [term, setTerm] = useState(search.q ?? '');
  useEffect(() => setTerm(search.q ?? ''), [search.q]);
  useEffect(() => {
    if ((search.q ?? '') === term.trim()) return;
    const t = setTimeout(() => setSearch({ q: term.trim() || undefined }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  const period = search.period ?? '365';
  const { from, to } = periodDates(period);
  const page = Math.max(1, Number(search.page) || 1);
  const pageSize = [10, 25, 50, 100].includes(Number(search.pageSize)) ? Number(search.pageSize) : 25;
  const sort = search.sort ?? 'name';
  const dir = search.dir === 'desc' ? 'desc' : 'asc';
  const [drill, setDrill] = useState<ProductRow | null>(null);

  const query = { q: search.q, categoryId: search.category, season: search.season, from, to, page, pageSize, sort, dir };
  const list = useQuery({
    queryKey: ['products', query],
    queryFn: () => api<Page<ProductRow> & { categoryCount: number }>('/products', { query }),
    placeholderData: keepPreviousData,
  });
  const facets = useQuery({ queryKey: ['product-facets'], queryFn: () => api<ProductFacets>('/products/facets') });

  const notConnected = sync.data?.configured === false;
  const filtered = Boolean(search.q || search.category || search.season);
  const sorting: SortingState = [{ id: sort, desc: dir === 'desc' }];

  const findCustomers = (p: ProductRow, op: 'purchased' | 'not_purchased') =>
    navigate({ to: '/segments', search: { product: p.id, productName: p.name, op } as never });

  const columns = useMemo<ColumnDef<ProductRow>[]>(
    () => [
      {
        id: 'name',
        accessorFn: (r) => r.name,
        header: 'Product',
        cell: ({ row }) => {
          const p = row.original;
          return (
            <div className="min-w-0">
              <div className="font-semibold">{p.name}</div>
              <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted">
                {p.sku ? `SKU ${p.sku}` : 'No SKU'}
                {p.deletedInWoo && <Badge tone="red">Deleted in WooCommerce</Badge>}
              </div>
            </div>
          );
        },
      },
      { id: 'category', header: 'Category', enableSorting: false, cell: ({ row }) => row.original.categories.map((c) => c.name).join(', ') || '–' },
      {
        id: 'variations',
        header: 'Variations',
        enableSorting: false,
        meta: { align: 'right', width: '96px' },
        cell: ({ row }) => {
          const p = row.original;
          const label = num(p.variationCount || 1);
          return (
            <button type="button" className="link tabular-nums" onClick={() => setDrill(p)} aria-label={`Show variations of ${p.name}`}>
              {label}
            </button>
          );
        },
      },
      { id: 'price', accessorFn: (r) => r.priceMin, header: 'Price', meta: { align: 'right' }, cell: ({ row }) => priceRange(row.original.priceMin, row.original.priceMax) },
      { id: 'unitsSold', accessorFn: (r) => r.unitsSold, header: 'Units sold', meta: { align: 'right' }, cell: ({ row }) => num(row.original.unitsSold) },
      { id: 'customers', accessorFn: (r) => r.customers, header: 'Customers', meta: { align: 'right' }, cell: ({ row }) => num(row.original.customers) },
      {
        id: 'seasons',
        header: 'Seasons',
        enableSorting: false,
        cell: ({ row }) =>
          row.original.seasons.length ? (
            <span className="flex flex-wrap gap-1">
              {row.original.seasons.map((s) => (
                <Badge key={s} tone="green" dot={false}>
                  {s}
                </Badge>
              ))}
            </span>
          ) : (
            <Badge tone="grey" dot={false}>
              Not mapped
            </Badge>
          ),
      },
      {
        id: 'find',
        header: () => <span className="block text-right">Find customers</span>,
        enableSorting: false,
        meta: { align: 'right', width: '190px' },
        cell: ({ row }) => (
          <span className="inline-flex items-center gap-1">
            <Button size="sm" onClick={() => findCustomers(row.original, 'purchased')} disabledReason={can(P.CUSTOMERS_VIEW) ? undefined : 'Your role cannot view customers.'}>
              Buyers
            </Button>
            <Button size="sm" variant="ghost" onClick={() => findCustomers(row.original, 'not_purchased')} disabledReason={can(P.CUSTOMERS_VIEW) ? undefined : 'Your role cannot view customers.'}>
              Non-buyers
            </Button>
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const lastSync = facets.data?.lastProductSyncAt;

  return (
    <div>
      <PageHeader
        title="Products"
        subtitle="Product, category and variation catalogue mirrored from WooCommerce, used by segment filters and seasonal mapping."
        actions={
          <Button asChild>
            <Link to="/segments/seasonal">
              <CalendarDays />
              Manage season mapping
            </Link>
          </Button>
        }
      />

      {notConnected ? (
        <Banner tone="info" title="WooCommerce is not connected" className="mb-4" action={can(P.SETTINGS_MANAGE) ? <Link to="/settings" search={{ section: 'woocommerce' } as never} className="link text-[13px]">Open Settings</Link> : undefined}>
          Products appear here once the store is connected in Settings › WooCommerce and the historical migration has run. Products are never edited from the CRM.
        </Banner>
      ) : (
        <div role="status" className="mb-4 flex items-start gap-3 rounded-[10px] border border-[#bcdcc2] bg-green-tint px-4 py-3 text-[13.5px] text-text/85">
          <Info className="mt-0.5 size-[18px] shrink-0 text-green" aria-hidden />
          <p>
            Products are read-only here. Edit products in WooCommerce; changes sync automatically.{' '}
            {lastSync ? `Last product sync ${dateTime(lastSync, true)}.` : 'No product sync has run yet.'}
          </p>
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchInput value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search product or SKU" aria-label="Search products" className="w-full sm:w-80" />
        <Select aria-label="Category" value={search.category ?? ''} onChange={(e) => setSearch({ category: e.target.value || undefined })} className="w-48">
          <option value="">Category: Any</option>
          {(facets.data?.categories ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({num(c.productCount)})
            </option>
          ))}
        </Select>
        <Select aria-label="Season" value={search.season ?? ''} onChange={(e) => setSearch({ season: e.target.value || undefined })} className="w-44">
          <option value="">Season: Any</option>
          {(facets.data?.seasons ?? []).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
          <option value="NOT_MAPPED">Not mapped</option>
        </Select>
        <Select aria-label="Sales period" value={period} onChange={(e) => setSearch({ period: e.target.value === '365' ? undefined : e.target.value })} className="w-52">
          {PERIODS.map((p) => (
            <option key={p.value} value={p.value}>
              Sold: {p.label}
            </option>
          ))}
        </Select>
      </div>

      {list.isError ? (
        <div className="card">
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        </div>
      ) : (
        <>
          <DataTable
            data={list.data?.items ?? []}
            columns={columns}
            loading={list.isLoading}
            sorting={sorting}
            onSortingChange={(updater) => {
              const next = typeof updater === 'function' ? updater(sorting) : updater;
              const s = next[0];
              if (s) setSearch({ sort: s.id, dir: s.desc ? 'desc' : 'asc' });
            }}
            getRowId={(r) => r.id}
            rowClassName={(r) => (r.deletedInWoo ? 'text-muted' : undefined)}
            minWidth={980}
            empty={
              filtered ? (
                <EmptyState
                  title="No products match"
                  action={
                    <button type="button" className="link text-[13.5px]" onClick={() => navigate({ to: '/products', search: {} as never, replace: true })}>
                      Clear all filters
                    </button>
                  }
                >
                  Try another category, season or search term.
                </EmptyState>
              ) : (
                <EmptyState title="No products yet">{notConnected ? 'Products appear here once WooCommerce is connected in Settings.' : 'Products appear here after the first product sync.'}</EmptyState>
              )
            }
          />
          {(list.data?.total ?? 0) > 0 && (
            <Pagination
              page={page}
              pageSize={pageSize}
              total={list.data!.total}
              label={`${num(list.data!.categoryCount)} categories`}
              onPage={(p) => setSearch({ page: String(p) }, false)}
              onPageSize={(n) => setSearch({ pageSize: String(n) })}
            />
          )}
        </>
      )}

      <VariationDialog product={drill} from={from} to={to} periodLabel={PERIODS.find((p) => p.value === period)?.label ?? ''} onClose={() => setDrill(null)} />
    </div>
  );
}

function VariationDialog({ product, from, to, periodLabel, onClose }: { product: ProductRow | null; from?: string; to?: string; periodLabel: string; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['product-variations', product?.id, from, to],
    queryFn: () => api<VariationData>(`/products/${product!.id}/variations`, { query: { from, to } }),
    enabled: Boolean(product),
  });
  const d = q.data;
  const rows = d ? [...d.variations.map((v) => ({ key: v.id, label: v.label, sku: v.sku, unitsSold: v.unitsSold, customers: v.customers })), ...d.other.map((o, i) => ({ key: `o${i}`, label: o.label, sku: null, unitsSold: o.unitsSold, customers: o.customers }))] : [];
  return (
    <Dialog open={Boolean(product)} onOpenChange={(v) => !v && onClose()} size="md" title={product ? `${product.name} · variations` : ''} description={`Units sold and customers, ${periodLabel.toLowerCase()}. Counts only orders in the agreed sales statuses.`}>
      {product?.deletedInWoo && (
        <Banner tone="warning" className="mb-3">
          This product was deleted in WooCommerce. It stays here for order history and filters.
        </Banner>
      )}
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !d ? (
        <LoadingRows rows={3} cols={3} />
      ) : rows.length === 0 ? (
        <EmptyState title="No variations or sales">This product has no variations and no sales in the selected period.</EmptyState>
      ) : (
        <div className="overflow-x-auto rounded-[10px] border border-line">
          <table className="w-full text-[13.5px]">
            <thead className="bg-[#fafaf8]">
              <tr className="border-b border-line">
                <th className="th h-9 px-3 text-left">Variation</th>
                <th className="th px-3 text-right">Units sold</th>
                <th className="th px-3 text-right">Customers</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-b border-line last:border-b-0">
                  <td className="px-3 py-2.5">
                    {r.label}
                    {r.sku && <span className="block text-[12px] text-muted">SKU {r.sku}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(r.unitsSold)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">{num(r.customers)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}
