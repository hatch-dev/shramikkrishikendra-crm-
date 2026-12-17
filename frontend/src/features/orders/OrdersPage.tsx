import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { Download, RefreshCw } from 'lucide-react';
import { api, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { useSyncStatus } from '@/lib/queries';
import { date, isoDay, money, num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Badge, Banner, Button, DataTable, EmptyState, ErrorState, MultiSelect, PageHeader, Pagination, SearchInput, Select, SidePanel, StatusBadge, toast } from '@/components/ui';
import { OrderDetail } from './OrderDetail';
import { OrderExportDialog } from './OrderExportDialog';
import type { OrderFacets, OrderRow } from './types';

type Search = Record<string, string | undefined>;

const DATE_PRESETS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: '365', label: 'Last 12 months' },
  { value: 'fy', label: 'This financial year' },
  { value: 'all', label: 'Any time' },
  { value: 'custom', label: 'Custom range' },
];

const VALUE_PRESETS: { value: string; label: string; min?: number; max?: number }[] = [
  { value: '', label: 'Any' },
  { value: 'lt1000', label: 'Under ₹1,000', max: 999.99 },
  { value: '1000-5000', label: '₹1,000–5,000', min: 1000, max: 5000 },
  { value: '5000-20000', label: '₹5,000–20,000', min: 5000, max: 20000 },
  { value: 'gt20000', label: 'Above ₹20,000', min: 20000.01 },
];

function presetDates(preset: string, s: Search): { from?: string; to?: string } {
  const today = new Date();
  if (preset === 'all') return {};
  if (preset === 'custom') return { from: s.from, to: s.to };
  if (preset === 'fy') {
    const y = today.getMonth() >= 3 ? today.getFullYear() : today.getFullYear() - 1;
    return { from: `${y}-04-01`, to: isoDay(today) };
  }
  const days = Number(preset) || 30;
  return { from: isoDay(new Date(today.getTime() - (days - 1) * 86400000)), to: isoDay(today) };
}

const csvList = (v?: string) => (v ? v.split(',').filter(Boolean) : []);

function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(query);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

export function OrdersPage() {
  // The router parses numeric URL values (page=2, unmatched=1) as numbers: read everything as strings.
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(
    () => Object.fromEntries(Object.entries(rawSearch).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])) as Search,
    [rawSearch],
  );
  const navigate = useNavigate();
  const can = useCan();
  const sync = useSyncStatus();
  const wide = useMediaQuery('(min-width: 1280px)');
  const [exportOpen, setExportOpen] = useState(false);

  const setSearch = (patch: Search, resetPage = true) =>
    navigate({
      to: '/orders',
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

  // Search box: local state, pushed to the URL after a short pause.
  const [term, setTerm] = useState(search.q ?? '');
  useEffect(() => setTerm(search.q ?? ''), [search.q]);
  useEffect(() => {
    if ((search.q ?? '') === term.trim()) return;
    const t = setTimeout(() => setSearch({ q: term.trim() || undefined }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  const preset = search.range ?? '30';
  const { from, to } = presetDates(preset, search);
  const value = VALUE_PRESETS.find((v) => v.value === (search.value ?? '')) ?? VALUE_PRESETS[0]!;
  const page = Math.max(1, Number(search.page) || 1);
  const pageSize = [10, 25, 50, 100].includes(Number(search.pageSize)) ? Number(search.pageSize) : 25;
  const sort = search.sort ?? 'placedAt';
  const dir = search.dir === 'asc' ? 'asc' : 'desc';

  const filters = useMemo(
    () => ({
      q: search.q || undefined,
      status: csvList(search.status),
      state: csvList(search.state),
      productId: search.product || undefined,
      from,
      to,
      minTotal: value.min,
      maxTotal: value.max,
      unmatched: search.unmatched === '1' ? true : undefined,
    }),
    [search.q, search.status, search.state, search.product, from, to, value.min, value.max, search.unmatched],
  );

  const list = useQuery({
    queryKey: ['orders', filters, page, pageSize, sort, dir],
    queryFn: () => api<Page<OrderRow>>('/orders', { query: { ...filters, page, pageSize, sort, dir } }),
    placeholderData: keepPreviousData,
  });
  const facets = useQuery({ queryKey: ['order-facets'], queryFn: () => api<OrderFacets>('/orders/facets') });
  const products = useQuery({
    queryKey: ['product-options'],
    queryFn: () => api<Page<{ id: string; name: string; sku: string | null }>>('/products', { query: { pageSize: 200, sort: 'name' } }),
    staleTime: 5 * 60_000,
  });

  const syncNow = useMutation({
    mutationFn: () => api<{ id: string }>('/sync/reconcile', { method: 'POST' }),
    onSuccess: () => toast.success('Sync started. Progress is shown in Import / Export › WooCommerce sync.'),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const notConnected = sync.data?.configured === false;
  const filtered = Boolean(search.q || search.status || search.state || search.product || search.value || search.unmatched || preset !== '30');
  const sorting: SortingState = [{ id: sort, desc: dir === 'desc' }];
  const openOrder = (id: string | undefined) => setSearch({ order: id }, false);

  const columns = useMemo<ColumnDef<OrderRow>[]>(
    () => [
      {
        id: 'number',
        accessorFn: (r) => r.wooOrderId,
        header: 'Order',
        meta: { width: '96px' },
        cell: ({ row }) => (
          <button type="button" className="link font-semibold" onClick={(e) => { e.stopPropagation(); openOrder(row.original.id); }}>
            #{row.original.number}
          </button>
        ),
      },
      { id: 'placedAt', accessorFn: (r) => r.placedAt, header: 'Date', meta: { width: '104px' }, cell: ({ row }) => date(row.original.placedAt) },
      {
        id: 'customer',
        header: 'Customer',
        enableSorting: false,
        cell: ({ row }) => {
          const o = row.original;
          if (o.customer)
            return (
              <Link to="/customers/$customerId" params={{ customerId: o.customer.id }} onClick={(e) => e.stopPropagation()} className="link">
                {o.customer.fullName}
                {o.isGuest ? ' (guest)' : ''}
              </Link>
            );
          return (
            <span>
              {o.billingName ?? 'Unknown'}
              <span className="block text-[12.5px] text-muted">Not linked{o.isGuest ? ' · guest' : ''}</span>
            </span>
          );
        },
      },
      { id: 'state', header: 'State', enableSorting: false, cell: ({ row }) => row.original.state ?? '–' },
      { id: 'items', header: 'Items', enableSorting: false, meta: { align: 'right', width: '72px' }, cell: ({ row }) => num(row.original.itemCount) },
      {
        id: 'total',
        accessorFn: (r) => r.total,
        header: 'Total',
        meta: { align: 'right', width: '104px' },
        cell: ({ row }) => (
          <span>
            {money(row.original.total)}
            {Number(row.original.refundTotal) > 0 && <span className="block text-[12px] text-danger">−{money(row.original.refundTotal)} refunded</span>}
          </span>
        ),
      },
      { id: 'status', header: 'Status', enableSorting: false, cell: ({ row }) => <StatusBadge status={row.original.status} label={row.original.statusLabel} /> },
      {
        id: 'sync',
        header: 'Sync',
        enableSorting: false,
        cell: ({ row }) => (row.original.syncState === 'SYNCED' ? <Badge tone="green">Synced</Badge> : <Badge tone="yellow">Unmatched</Badge>),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const total = list.data?.total ?? 0;
  const selected = search.order;

  const table = (
    <div className="min-w-0">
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
            onRowClick={(r) => openOrder(r.id)}
            getRowId={(r) => r.id}
            rowClassName={(r) => (r.id === selected ? 'bg-brand-tint/50' : undefined)}
            minWidth={760}
            empty={
              filtered ? (
                <EmptyState
                  title="No orders match"
                  action={
                    <button type="button" className="link text-[13.5px]" onClick={() => navigate({ to: '/orders', search: {} as never, replace: true })}>
                      Clear all filters
                    </button>
                  }
                >
                  Try another status or date range.
                </EmptyState>
              ) : (
                <EmptyState title="No orders yet">
                  {notConnected ? 'Orders appear here once WooCommerce is connected in Settings and the historical migration has run.' : 'Orders appear here as WooCommerce sends them.'}
                </EmptyState>
              )
            }
          />
          {total > 0 && (
            <Pagination page={page} pageSize={pageSize} total={total} onPage={(p) => setSearch({ page: String(p) }, false)} onPageSize={(n) => setSearch({ pageSize: String(n) })} />
          )}
        </>
      )}
    </div>
  );

  return (
    <div>
      <PageHeader
        title="Orders"
        subtitle="All WooCommerce orders, synced automatically. WooCommerce stays the source of truth for orders and payments."
        actions={
          <>
            <Button onClick={() => setExportOpen(true)} disabledReason={can(P.DATA_EXPORT) ? (total === 0 ? 'No orders to export with these filters.' : undefined) : 'Your role cannot export data. Ask a Manager.'}>
              <Download />
              Export
            </Button>
            <Button
              onClick={() => syncNow.mutate()}
              loading={syncNow.isPending}
              loadingText="Starting…"
              disabledReason={!can(P.SYNC_CONTROL) ? 'Your role cannot run WooCommerce syncs.' : notConnected ? 'Connect WooCommerce in Settings first.' : undefined}
            >
              <RefreshCw />
              Sync now
            </Button>
          </>
        }
      />

      {notConnected && (
        <Banner tone="info" title="WooCommerce is not connected" className="mb-4" action={can(P.SETTINGS_MANAGE) ? <Link to="/settings" search={{ section: 'woocommerce' } as never} className="link text-[13px]">Open Settings</Link> : undefined}>
          Orders appear here once the store is connected in Settings › WooCommerce and the historical migration has run. Nothing is being synced right now.
        </Banner>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchInput value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search order number, customer or mobile" aria-label="Search orders" className="w-full sm:w-72" />
        <Select aria-label="Date" value={preset} onChange={(e) => setSearch(e.target.value === 'custom' ? { range: 'custom', from: from ?? isoDay(new Date(Date.now() - 29 * 86400000)), to: to ?? isoDay(new Date()) } : { range: e.target.value === '30' ? undefined : e.target.value, from: undefined, to: undefined })} className="w-48">
          {DATE_PRESETS.map((p) => (
            <option key={p.value} value={p.value}>
              Date: {p.label}
            </option>
          ))}
        </Select>
        {preset === 'custom' && (
          <span className="flex items-center gap-1.5">
            <input type="date" aria-label="From date" value={search.from ?? ''} max={search.to} onChange={(e) => setSearch({ from: e.target.value })} className="h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px]" />
            <span className="text-muted">–</span>
            <input type="date" aria-label="To date" value={search.to ?? ''} min={search.from} onChange={(e) => setSearch({ to: e.target.value })} className="h-9 rounded-[var(--radius-control)] border border-line bg-white px-2 text-[13px]" />
          </span>
        )}
        <MultiSelect
          label="Status"
          options={(facets.data?.statuses ?? []).map((s) => ({ value: s.value, label: s.label, count: s.count }))}
          value={csvList(search.status)}
          onChange={(v) => setSearch({ status: v.join(',') || undefined })}
          className="w-44"
        />
        <MultiSelect label="State" options={(facets.data?.states ?? []).map((s) => ({ value: s.value, count: s.count }))} value={csvList(search.state)} onChange={(v) => setSearch({ state: v.join(',') || undefined })} className="w-40" />
        <MultiSelect
          label="Product"
          single
          options={(products.data?.items ?? []).map((p) => ({ value: p.id, label: p.sku ? `${p.name} · ${p.sku}` : p.name }))}
          value={search.product ? [search.product] : []}
          onChange={(v) => setSearch({ product: v[0] })}
          className="w-44"
        />
        <Select aria-label="Order value" value={value.value} onChange={(e) => setSearch({ value: e.target.value || undefined })} className="w-48">
          {VALUE_PRESETS.map((v) => (
            <option key={v.value} value={v.value}>
              Value: {v.label}
            </option>
          ))}
        </Select>
        <Select aria-label="Customer link" value={search.unmatched === '1' ? '1' : ''} onChange={(e) => setSearch({ unmatched: e.target.value || undefined })} className="w-56">
          <option value="">Customer: Any</option>
          <option value="1">Customer: Not linked{facets.data ? ` (${num(facets.data.unmatched)})` : ''}</option>
        </Select>
      </div>

      {selected && wide ? (
        <div className="grid grid-cols-[minmax(0,1fr)_380px] items-start gap-4">
          {table}
          <div className="sticky top-4 max-h-[calc(100vh-6rem)] overflow-y-auto rounded-[12px]">
            <OrderDetail key={selected} id={selected} onClose={() => openOrder(undefined)} />
          </div>
        </div>
      ) : (
        table
      )}

      {!wide && (
        <SidePanel open={Boolean(selected)} onOpenChange={(v) => !v && openOrder(undefined)} title="Order detail" width="max-w-lg">
          {selected && <OrderDetail key={selected} id={selected} onClose={() => openOrder(undefined)} framed={false} />}
        </SidePanel>
      )}

      <OrderExportDialog open={exportOpen} onOpenChange={setExportOpen} filters={filters} count={total} />
    </div>
  );
}
