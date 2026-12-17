import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { ColumnDef, RowSelectionState, SortingState } from '@tanstack/react-table';
import { Archive, Download, Eye, FileText, ListPlus, Pencil, Plus, RotateCcw, SlidersHorizontal, Upload, X } from 'lucide-react';
import { api, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { date, money, num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Button, Card, Chip, DataTable, EmptyState, ErrorState, Menu, MultiSelect, PageHeader, Pagination, SearchInput, StatusBadge, Tabs, toast } from '@/components/ui';
import {
  AddNoteDialog,
  AddTagDialog,
  AddToListDialog,
  ArchiveDialog,
  AssignDialog,
  CONSENT_LABELS,
  ExportDialog,
  SOURCE_LABELS,
  SOURCE_SHORT,
  location,
  maskMobile,
  useCounts,
  useFacets,
  useInvalidateCustomers,
  type ConsentStatus,
  type CustomerListItem,
  type CustomerSource,
} from './shared';

type View = 'all' | 'active' | 'inactive' | 'archived';
const FILTER_KEYS = ['state', 'district', 'source', 'tag', 'crop', 'consent'] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
const FILTER_LABELS: Record<FilterKey, string> = { state: 'State', district: 'District', source: 'Source', tag: 'Tag', crop: 'Crop type', consent: 'Consent' };
const SORT_LABELS: Record<string, [string, string]> = {
  name: ['name, A to Z', 'name, Z to A'],
  location: ['location, A to Z', 'location, Z to A'],
  orders: ['orders, lowest first', 'orders, highest first'],
  totalSpend: ['total spend, lowest first', 'total spend, highest first'],
  lastPurchase: ['last purchase, oldest first', 'last purchase, newest first'],
  createdAt: ['date added, oldest first', 'date added, newest first'],
};

function arr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v) return v.split(',').filter(Boolean);
  return [];
}

export function CustomersPage() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const can = useCan();
  const invalidate = useInvalidateCustomers();

  const view = (['all', 'active', 'inactive', 'archived'].includes(String(search.view)) ? search.view : 'all') as View;
  const q = typeof search.q === 'string' ? search.q : '';
  const importJobId = typeof search.importJobId === 'string' ? search.importJobId : '';
  const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, arr(search[k])])) as Record<FilterKey, string[]>;
  const sort = typeof search.sort === 'string' && SORT_LABELS[search.sort] ? search.sort : 'lastPurchase';
  const dir = search.dir === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(search.page) || 1);
  const pageSize = [10, 25, 50, 100].includes(Number(search.pageSize)) ? Number(search.pageSize) : 25;

  const setSearch = (patch: Record<string, unknown>, resetPage = true) => {
    const next: Record<string, unknown> = { ...search, ...patch };
    if (resetPage && !('page' in patch)) delete next.page;
    for (const [k, v] of Object.entries(next)) {
      if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) delete next[k];
      else if (Array.isArray(v)) next[k] = v.join(',');
    }
    navigate({ to: '/customers', search: next as never, replace: true });
  };

  // Debounced search box → URL
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    if (text === q) return;
    const t = setTimeout(() => setSearch({ q: text.trim() || undefined }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const apiFilters = { view, q: q || undefined, importJobId: importJobId || undefined, ...Object.fromEntries(FILTER_KEYS.map((k) => [k, filters[k]])) };
  const list = useQuery({
    queryKey: ['customers', 'list', apiFilters, sort, dir, page, pageSize],
    queryFn: () => api<Page<CustomerListItem>>('/customers', { query: { ...apiFilters, sort, dir, page, pageSize } }),
    placeholderData: keepPreviousData,
  });
  const counts = useCounts();
  const facets = useFacets();

  // Selection is cleared whenever the result set changes.
  const [selection, setSelection] = useState<RowSelectionState>({});
  const filterKey = JSON.stringify(apiFilters);
  useEffect(() => setSelection({}), [filterKey]);
  const selectedIds = Object.keys(selection).filter((k) => selection[k]);

  const [dialog, setDialog] = useState<null | { kind: 'archive' | 'tag' | 'list' | 'assign' | 'export' | 'exportSelected' | 'note'; ids: string[]; name?: string }>(null);
  const close = () => setDialog(null);

  const hasFilters = Boolean(q) || Boolean(importJobId) || FILTER_KEYS.some((k) => filters[k].length > 0);
  const clearAll = () => setSearch({ q: undefined, importJobId: undefined, ...Object.fromEntries(FILTER_KEYS.map((k) => [k, undefined])) });

  const restore = async (c: CustomerListItem) => {
    try {
      await api(`/customers/${c.id}/restore`, { body: {} });
      toast.success(`${c.fullName} restored`);
      invalidate();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const facetOptions = useMemo(() => {
    const f = facets.data;
    const districts = (f?.districts ?? []).filter((d) => !filters.state.length || (d.state && filters.state.includes(d.state)));
    const districtMap = new Map<string, number>();
    for (const d of districts) districtMap.set(d.value, (districtMap.get(d.value) ?? 0) + d.count);
    return {
      state: (f?.states ?? []).map((s) => ({ value: s.value, count: s.count })),
      district: [...districtMap].map(([value, count]) => ({ value, count })),
      source: (f?.sources ?? []).map((s) => ({ value: s.value, label: s.label })),
      tag: (f?.tags ?? []).map((t) => ({ value: t })),
      crop: (f?.crops ?? []).map((c) => ({ value: c })),
      consent: (f?.consent ?? []).map((c) => ({ value: c, label: CONSENT_LABELS[c] })),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facets.data, filters.state.join(',')]);

  const chipLabel = (k: FilterKey, v: string) => (k === 'source' ? SOURCE_LABELS[v as CustomerSource] ?? v : k === 'consent' ? CONSENT_LABELS[v as ConsentStatus] ?? v : v);

  const columns = useMemo<ColumnDef<CustomerListItem>[]>(
    () => [
      {
        id: 'name',
        header: 'Customer',
        accessorFn: (c) => c.fullName,
        enableSorting: true,
        meta: { width: '22%' },
        cell: ({ row: { original: c } }) => (
          <div className="flex min-w-0 flex-col">
            <Link to="/customers/$customerId" params={{ customerId: c.id }} onClick={(e) => e.stopPropagation()} className="link truncate">
              {c.fullName}
            </Link>
            <span className="truncate text-[12.5px] text-muted">{maskMobile(c.mobileDisplay)}</span>
          </div>
        ),
      },
      { id: 'location', header: 'Location', accessorFn: (c) => location(c), enableSorting: true, cell: ({ row: { original: c } }) => <span className="block max-w-40">{location(c)}</span> },
      { id: 'source', header: 'Source', enableSorting: false, cell: ({ row: { original: c } }) => <span className="block max-w-36">{SOURCE_SHORT[c.source] ?? c.sourceLabel}</span> },
      { id: 'orders', header: 'Orders', accessorFn: (c) => c.orderCount, enableSorting: true, meta: { align: 'right' }, cell: ({ row: { original: c } }) => num(c.orderCount) },
      { id: 'totalSpend', header: 'Total spend', accessorFn: (c) => c.totalSpend, enableSorting: true, meta: { align: 'right' }, cell: ({ row: { original: c } }) => money(c.totalSpend) },
      { id: 'lastPurchase', header: 'Last purchase', accessorFn: (c) => c.lastOrderAt, enableSorting: true, cell: ({ row: { original: c } }) => <span className="whitespace-nowrap">{c.lastOrderAt ? date(c.lastOrderAt) : '–'}</span> },
      {
        id: 'tags',
        header: 'Tags',
        enableSorting: false,
        cell: ({ row: { original: c } }) =>
          c.tags.length ? (
            <div className="flex max-w-40 flex-col items-start gap-1">
              {c.tags.slice(0, 3).map((t) => (
                <Chip key={t} className="whitespace-nowrap">
                  {t}
                </Chip>
              ))}
              {c.tags.length > 3 && <span className="text-[12px] text-muted">+{c.tags.length - 3} more</span>}
            </div>
          ) : (
            <span className="text-muted">–</span>
          ),
      },
      { id: 'consent', header: 'Consent', enableSorting: false, cell: ({ row: { original: c } }) => <StatusBadge status={c.consentStatus} /> },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        meta: { width: '52px', align: 'right' },
        cell: ({ row: { original: c } }) => (
          <span onClick={(e) => e.stopPropagation()}>
            <Menu
              label={`Actions for ${c.fullName}`}
              items={[
                { label: 'View profile', icon: <Eye />, onSelect: () => navigate({ to: '/customers/$customerId', params: { customerId: c.id } }) },
                { label: 'Edit', icon: <Pencil />, onSelect: () => navigate({ to: '/customers/$customerId/edit', params: { customerId: c.id } }), hidden: !can(P.CUSTOMERS_EDIT) || c.status !== 'ACTIVE' },
                { label: 'Add note', icon: <FileText />, onSelect: () => setDialog({ kind: 'note', ids: [c.id], name: c.fullName }), hidden: !can(P.CUSTOMERS_NOTES) },
                { label: 'Add to list', icon: <ListPlus />, onSelect: () => setDialog({ kind: 'list', ids: [c.id] }), hidden: !can(P.LISTS_EDIT) || c.status !== 'ACTIVE' },
                c.status === 'ARCHIVED'
                  ? { label: 'Restore', icon: <RotateCcw />, onSelect: () => restore(c), hidden: !can(P.CUSTOMERS_ARCHIVE) }
                  : { label: 'Archive', icon: <Archive />, danger: true, onSelect: () => setDialog({ kind: 'archive', ids: [c.id], name: c.fullName }), hidden: !can(P.CUSTOMERS_ARCHIVE) },
              ]}
            />
          </span>
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [can],
  );

  const sorting: SortingState = [{ id: sort, desc: dir === 'desc' }];
  const total = list.data?.total ?? 0;
  const exportReason = can(P.DATA_EXPORT) ? undefined : 'Your role cannot export customer data. Ask a Manager.';

  return (
    <div>
      <PageHeader
        title="Customers"
        subtitle="One consolidated profile per customer from WooCommerce, Excel imports and manual entry."
        actions={
          <>
            {can(P.IMPORT_RUN) && (
              <Button asChild>
                <Link to="/import-export/import/new">
                  <Upload />
                  Import
                </Link>
              </Button>
            )}
            <Button onClick={() => setDialog({ kind: 'export', ids: [] })} disabledReason={exportReason} disabled={total === 0}>
              <Download />
              Export
            </Button>
            {can(P.CUSTOMERS_EDIT) && (
              <Button variant="primary" asChild>
                <Link to="/customers/new">
                  <Plus />
                  Add customer
                </Link>
              </Button>
            )}
          </>
        }
      />

      <Tabs<View | 'duplicates'>
        className="mb-4"
        value={view}
        onChange={(v) => (v === 'duplicates' ? navigate({ to: '/customers/duplicates' }) : setSearch({ view: v === 'all' ? undefined : v }))}
        items={[
          { value: 'all', label: 'All', count: counts.data?.all },
          { value: 'active', label: 'Active', count: counts.data?.active },
          { value: 'inactive', label: 'Inactive', count: counts.data?.inactive },
          { value: 'archived', label: 'Archived', count: counts.data?.archived },
          ...(can(P.CUSTOMERS_MERGE) ? [{ value: 'duplicates' as const, label: 'Possible duplicates', count: counts.data?.duplicates }] : []),
        ]}
      />

      <div className="flex flex-wrap items-center gap-2">
        <SearchInput aria-label="Search customers" placeholder="Search name, mobile, email or PIN code" value={text} onChange={(e) => setText(e.target.value)} className="w-full sm:w-64" />
        {FILTER_KEYS.map((k) => (
          <MultiSelect key={k} label={FILTER_LABELS[k]} options={facetOptions[k]} value={filters[k]} onChange={(v) => setSearch(k === 'state' ? { state: v, district: undefined } : { [k]: v })} />
        ))}
      </div>
      <div className="mt-2">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/segments">
            <SlidersHorizontal />
            Advanced filters
          </Link>
        </Button>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {q && (
            <Chip onRemove={() => setSearch({ q: undefined })} className="border border-line bg-white">
              Search: {q}
            </Chip>
          )}
          {importJobId && (
            <Chip onRemove={() => setSearch({ importJobId: undefined })} className="border border-line bg-white">
              From one import batch
            </Chip>
          )}
          {FILTER_KEYS.flatMap((k) =>
            filters[k].map((v) => (
              <Chip key={`${k}:${v}`} onRemove={() => setSearch({ [k]: filters[k].filter((x) => x !== v) })} className="border border-line bg-white">
                {FILTER_LABELS[k]}: {chipLabel(k, v)}
              </Chip>
            )),
          )}
          {hasFilters && (
            <button type="button" onClick={clearAll} className="link text-[13px]">
              Clear all
            </button>
          )}
        </div>
        <span className="text-[13px] text-muted">{list.data ? `${num(total)} customer${total === 1 ? '' : 's'}` : ''}</span>
      </div>

      {selectedIds.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[10px] bg-text px-4 py-2.5 text-white" role="region" aria-label="Bulk actions">
          <span className="mr-2 text-[13.5px] font-semibold">{num(selectedIds.length)} selected</span>
          {view !== 'archived' && (
            <>
              {can(P.CUSTOMERS_TAGS) && (
                <Button variant="dark" size="sm" onClick={() => setDialog({ kind: 'tag', ids: selectedIds })}>
                  Add tag
                </Button>
              )}
              {can(P.LISTS_EDIT) && (
                <Button variant="dark" size="sm" onClick={() => setDialog({ kind: 'list', ids: selectedIds })}>
                  Add to static list
                </Button>
              )}
              {can(P.CUSTOMERS_EDIT) && (
                <Button variant="dark" size="sm" onClick={() => setDialog({ kind: 'assign', ids: selectedIds })}>
                  Assign to sales executive
                </Button>
              )}
            </>
          )}
          {can(P.DATA_EXPORT) && (
            <Button variant="dark" size="sm" onClick={() => setDialog({ kind: 'exportSelected', ids: selectedIds })}>
              Export selected
            </Button>
          )}
          {view !== 'archived' && can(P.CUSTOMERS_ARCHIVE) && (
            <Button variant="dark" size="sm" onClick={() => setDialog({ kind: 'archive', ids: selectedIds })}>
              Archive
            </Button>
          )}
          <button type="button" onClick={() => setSelection({})} className="ml-auto rounded-md p-1 text-white/80 hover:bg-white/10 hover:text-white" aria-label="Clear selection">
            <X className="size-4" />
          </button>
        </div>
      )}

      <div className="mt-3">
        {list.isError ? (
          <Card>
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          </Card>
        ) : (
          <DataTable
            data={list.data?.items ?? []}
            columns={columns}
            loading={list.isLoading}
            sorting={sorting}
            onSortingChange={(updater) => {
              const next = typeof updater === 'function' ? updater(sorting) : updater;
              const s = next[0];
              if (s) setSearch({ sort: s.id === 'lastPurchase' ? undefined : s.id, dir: s.desc ? undefined : 'asc' });
            }}
            selectable
            rowSelection={selection}
            onRowSelectionChange={setSelection}
            getRowId={(c) => c.id}
            onRowClick={(c) => navigate({ to: '/customers/$customerId', params: { customerId: c.id } })}
            minWidth={980}
            className={list.isFetching && !list.isLoading ? 'opacity-70 transition-opacity' : undefined}
            empty={
              hasFilters ? (
                <EmptyState title="No customers match these filters" action={<Button onClick={clearAll}>Clear all filters</Button>}>
                  Remove a filter or search by mobile number instead.
                </EmptyState>
              ) : view === 'archived' ? (
                <EmptyState title="No archived customers">Archived customers appear here and can be restored.</EmptyState>
              ) : (
                <EmptyState
                  title="No customers yet"
                  action={
                    can(P.CUSTOMERS_EDIT) && (
                      <Button variant="primary" asChild>
                        <Link to="/customers/new">
                          <Plus />
                          Add customer
                        </Link>
                      </Button>
                    )
                  }
                >
                  Customers appear here from WooCommerce sync, Excel imports and manual entry.
                </EmptyState>
              )
            }
          />
        )}
        {list.data && total > 0 && (
          <Pagination
            page={page}
            pageSize={pageSize}
            total={total}
            label={`sorted by ${SORT_LABELS[sort]![dir === 'desc' ? 1 : 0]}`}
            onPage={(p) => setSearch({ page: p === 1 ? undefined : p }, false)}
            onPageSize={(n) => setSearch({ pageSize: n === 25 ? undefined : n })}
          />
        )}
      </div>

      <ArchiveDialog open={dialog?.kind === 'archive'} onOpenChange={(v) => !v && close()} ids={dialog?.ids ?? []} name={dialog?.name} onDone={() => setSelection({})} />
      <AddTagDialog open={dialog?.kind === 'tag'} onOpenChange={(v) => !v && close()} ids={dialog?.ids ?? []} suggestions={facets.data?.tags ?? []} onDone={() => setSelection({})} />
      <AddToListDialog open={dialog?.kind === 'list'} onOpenChange={(v) => !v && close()} ids={dialog?.ids ?? []} onDone={() => setSelection({})} />
      <AssignDialog open={dialog?.kind === 'assign'} onOpenChange={(v) => !v && close()} ids={dialog?.ids ?? []} users={facets.data?.users ?? []} onDone={() => setSelection({})} />
      <ExportDialog open={dialog?.kind === 'export'} onOpenChange={(v) => !v && close()} count={total} filters={apiFilters} />
      <ExportDialog open={dialog?.kind === 'exportSelected'} onOpenChange={(v) => !v && close()} count={dialog?.ids.length ?? 0} filters={{ view, ids: dialog?.ids ?? [] }} title={`Export ${num(dialog?.ids.length ?? 0)} selected customers`} />
      {dialog?.kind === 'note' && <AddNoteDialog open onOpenChange={(v) => !v && close()} customerId={dialog.ids[0]!} name={dialog.name} />}
    </div>
  );
}
