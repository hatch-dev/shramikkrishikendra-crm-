import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import type { ColumnDef, RowSelectionState } from '@tanstack/react-table';
import { Download, Filter, Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { dateTime, money, num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  DataTable,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  KpiCard,
  LoadingRows,
  Menu,
  PageHeader,
  Pagination,
  SearchInput,
  Select,
  Skeleton,
  StatusBadge,
  toast,
} from '@/components/ui';
import { REASON_LABELS, type Breakdown } from '@/features/segments/types';
import { RenameListDialog } from './ListsPage';

interface ListDetail {
  id: string;
  name: string;
  type: 'STATIC' | 'DYNAMIC';
  segmentId: string | null;
  segment: { id: string; name: string } | null;
  source: string;
  rulesSummary: string | null;
  memberCount: number;
  eligibleCount: number;
  lastRefreshedAt: string | null;
  ownerName: string | null;
  createdAt: string;
  breakdown: Breakdown;
  campaigns: { id: string; name: string; status: string; scheduledAt: string | null }[];
}
interface Member {
  id: string;
  code: string;
  fullName: string;
  mobileDisplay: string | null;
  location: string;
  orderCount: number;
  totalSpend: number;
  reason: string;
  eligible: boolean;
  reasonLabel: string | null;
}

const ELIGIBILITY_FILTERS = [
  { value: 'all', label: 'Eligibility: All' },
  { value: 'eligible', label: 'Eligible' },
  { value: 'excluded', label: 'Excluded (any reason)' },
  ...['OPTED_OUT', 'UNVERIFIED', 'NOT_GIVEN', 'INVALID_MOBILE', 'SUPPRESSED', 'DUPLICATE'].map((r) => ({ value: r, label: `Excluded: ${REASON_LABELS[r]}` })),
];

export function ListDetailPage() {
  const { listId } = useParams({ strict: false }) as { listId: string };
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const canEdit = can(P.LISTS_EDIT);

  const list = useQuery({ queryKey: ['lists', listId], queryFn: () => api<ListDetail>(`/lists/${listId}`) });
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [eligibility, setEligibility] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [refreshNote, setRefreshNote] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();
  const [removeOpen, setRemoveOpen] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => (setDebouncedQ(q), setPage(1)), 350);
    return () => clearTimeout(t);
  }, [q]);

  const members = useQuery({
    queryKey: ['lists', listId, 'members', debouncedQ, eligibility, page, pageSize],
    queryFn: () => api<Page<Member>>(`/lists/${listId}/members`, { query: { q: debouncedQ || undefined, eligibility, page, pageSize } }),
    placeholderData: keepPreviousData,
  });

  const refresh = useMutation({
    mutationFn: () => api<{ before: number; after: number; delta: number }>(`/lists/${listId}/refresh`, { body: {} }),
    onMutate: () => setRefreshNote(null),
    onSuccess: (r) => {
      setRefreshNote(`Refreshed members from the segment rules: ${num(r.before)} → ${num(r.after)} (${r.delta >= 0 ? '+' : ''}${num(r.delta)}).`);
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const selectedIds = Object.keys(selection).filter((k) => selection[k]);
  const removeMembers = async () => {
    try {
      const r = await api<{ removed: number }>(`/lists/${listId}/members/remove`, { body: { customerIds: selectedIds } });
      toast.success(`${num(r.removed)} member${r.removed === 1 ? '' : 's'} removed`);
      setSelection({});
      qc.invalidateQueries({ queryKey: ['lists'] });
    } catch (e) {
      toast.error(errorMessage(e));
      throw e;
    }
  };

  const l = list.data;
  const isStatic = l?.type === 'STATIC';
  const columns = useMemo<ColumnDef<Member>[]>(
    () => [
      {
        id: 'customer',
        header: 'Customer',
        cell: ({ row: { original: m } }) => (
          <Link to="/customers/$customerId" params={{ customerId: m.id }} className="link font-semibold">
            {m.fullName}
          </Link>
        ),
      },
      { id: 'mobile', header: 'Mobile', cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{row.original.mobileDisplay ?? '–'}</span> },
      { id: 'location', header: 'Location', cell: ({ row }) => row.original.location || '–' },
      { id: 'orders', header: 'Orders', meta: { align: 'right' }, cell: ({ row }) => <span className="tabular-nums">{num(row.original.orderCount)}</span> },
      { id: 'spend', header: 'Total spend', meta: { align: 'right' }, cell: ({ row }) => <span className="tabular-nums">{money(row.original.totalSpend)}</span> },
      { id: 'eligibility', header: 'Campaign eligibility', cell: ({ row }) => <StatusBadge status={row.original.eligible ? 'ELIGIBLE' : 'EXCLUDED'} /> },
      { id: 'reason', header: 'Reason', cell: ({ row }) => <span className="text-muted">{row.original.reasonLabel ?? '–'}</span> },
    ],
    [],
  );

  if (list.isError) {
    return (
      <div>
        <PageHeader crumbs={[{ label: 'Lists', to: '/lists' }, { label: 'List' }]} title="List" />
        <Card>
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        </Card>
      </div>
    );
  }

  const b = l?.breakdown;
  const filtersActive = Boolean(debouncedQ) || eligibility !== 'all';
  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'Lists', to: '/lists' }, { label: l?.name ?? '…' }]}
        title={l?.name ?? <Skeleton className="h-8 w-72" />}
        badges={l ? <StatusBadge status={l.type} /> : undefined}
        subtitle={
          l && (
            <>
              {l.segment ? (
                <>
                  From segment{' '}
                  <Link to="/segments/$segmentId" params={{ segmentId: l.segment.id }} className="link font-semibold">
                    {l.segment.name}
                  </Link>
                </>
              ) : (
                l.source
              )}
              {l.type === 'DYNAMIC' && l.rulesSummary ? ` (${l.rulesSummary})` : ''}
              {' · '}
              {l.type === 'DYNAMIC' ? `Refreshed ${l.lastRefreshedAt ? dateTime(l.lastRefreshedAt, true) : 'never'}` : `Fixed ${dateTime(l.createdAt, true)}`}
              {l.ownerName ? ` · Created by ${l.ownerName}` : ''}
            </>
          )
        }
        actions={
          l && (
            <>
              {l.type === 'DYNAMIC' && (
                <Button onClick={() => refresh.mutate()} loading={refresh.isPending} loadingText="Refreshing…" disabledReason={canEdit ? undefined : 'Your role cannot refresh lists.'}>
                  <RefreshCw />
                  Refresh now
                </Button>
              )}
              {l.segment && can(P.SEGMENTS_EDIT) && (
                <Button asChild>
                  <Link to="/segments/$segmentId" params={{ segmentId: l.segment.id }}>
                    <Filter />
                    Edit rules
                  </Link>
                </Button>
              )}
              <Button onClick={() => setExportOpen(true)} disabledReason={can(P.DATA_EXPORT) ? undefined : 'Your role cannot export data. Ask a Manager.'}>
                <Download />
                Export
              </Button>
              {can(P.CAMPAIGNS_PREPARE) && (
                <Button variant="primary" asChild>
                  <Link to="/campaigns/new" search={{ listId: l.id } as never}>
                    <Send />
                    Create campaign
                  </Link>
                </Button>
              )}
              {canEdit && (
                <Menu
                  items={[
                    { label: 'Rename', icon: <Pencil />, onSelect: () => setRenaming(true) },
                    { label: 'Delete list', icon: <Trash2 />, danger: true, onSelect: () => (setDeleteError(undefined), setDeleteOpen(true)) },
                  ]}
                />
              )}
            </>
          )
        }
      />

      {refresh.isPending && (
        <Banner tone="info" className="mb-4">
          Refreshing members from the segment rules…
        </Banner>
      )}
      {refreshNote && (
        <Banner tone="success" className="mb-4">
          {refreshNote}
        </Banner>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
        {!b
          ? Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="card flex flex-col gap-3 p-4">
                <Skeleton className="w-16" />
                <Skeleton className="h-6 w-12" />
              </div>
            ))
          : [
              <KpiCard key="m" label="Members" value={num(b.total)} />,
              <KpiCard key="e" label="Eligible" value={num(b.eligible)} sub="can receive campaigns" subTone="green" />,
              <KpiCard key="o" label="Opted out" value={num(b.optedOut)} />,
              <KpiCard key="u" label="Consent unverified" value={num(b.unverified)} />,
              <KpiCard key="n" label="Consent not given" value={num(b.notGiven)} />,
              <KpiCard key="i" label="Invalid mobile" value={num(b.invalidMobile)} />,
              <KpiCard key="s" label="Suppressed" value={num(b.suppressed)} />,
              <KpiCard key="d" label="Duplicate mobiles" value={num(b.duplicateMobiles)} sub="removed automatically" />,
            ]}
      </div>

      <div className="mb-3 mt-5 flex flex-wrap items-center gap-2">
        <SearchInput aria-label="Search members" placeholder="Search members" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-80" />
        <Select aria-label="Eligibility" value={eligibility} onChange={(e) => (setEligibility(e.target.value), setPage(1))} className="w-56">
          {ELIGIBILITY_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </Select>
        {isStatic && canEdit && (
          <div className="flex gap-2 sm:ml-auto">
            <Button onClick={() => setAddOpen(true)}>
              <Plus />
              Add customers
            </Button>
            <Button onClick={() => setRemoveOpen(true)} disabledReason={selectedIds.length ? undefined : 'Select members to remove first.'}>
              <Trash2 />
              Remove selected{selectedIds.length ? ` (${selectedIds.length})` : ''}
            </Button>
          </div>
        )}
      </div>
      {isStatic && canEdit && <p className="-mt-1 mb-3 text-[12.5px] text-muted">Static lists only: members change only when you add or remove them.</p>}

      <Card>
        {members.isError ? (
          <ErrorState error={members.error} onRetry={() => members.refetch()} />
        ) : (
          <>
            <DataTable
              data={members.data?.items ?? []}
              columns={columns}
              loading={!members.data}
              getRowId={(m) => m.id}
              selectable={isStatic && canEdit}
              rowSelection={selection}
              onRowSelectionChange={setSelection}
              minWidth={860}
              empty={
                filtersActive ? (
                  <EmptyState title="No members match">Clear the search or choose another eligibility filter.</EmptyState>
                ) : (
                  <EmptyState title="This list has no members" action={isStatic && canEdit ? <Button onClick={() => setAddOpen(true)}>Add customers</Button> : undefined}>
                    {isStatic ? 'Add customers by hand, or create a list from a segment.' : 'No active customers match the rules right now. Refresh after new orders arrive or edit the rules.'}
                  </EmptyState>
                )
              }
            />
            {members.data && members.data.total > 0 && (
              <div className="border-t border-line px-4 py-3">
                <Pagination page={page} pageSize={pageSize} total={members.data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} label="members" />
              </div>
            )}
          </>
        )}
      </Card>

      {l && l.campaigns.length > 0 && (
        <Card className="mt-4">
          <CardHeader title="Campaigns using this list" />
          <CardBody>
            <ul className="flex flex-col divide-y divide-line">
              {l.campaigns.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                  <Link to="/campaigns/$campaignId" params={{ campaignId: c.id }} className="link font-semibold">
                    {c.name}
                  </Link>
                  <span className="flex items-center gap-3 text-[13px] text-muted">
                    {c.scheduledAt ? dateTime(c.scheduledAt, true) : null}
                    <StatusBadge status={c.status} />
                  </span>
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}

      {l && <ExportListDialog open={exportOpen} onOpenChange={setExportOpen} listId={l.id} count={l.memberCount} />}
      {l && <AddCustomersDialog open={addOpen} onOpenChange={setAddOpen} listId={l.id} />}
      <RenameListDialog list={renaming && l ? { id: l.id, name: l.name } : null} onClose={() => setRenaming(false)} />
      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={`Remove ${num(selectedIds.length)} member${selectedIds.length === 1 ? '' : 's'}?`}
        description="They are removed from this list only. Customers are not deleted."
        confirmLabel="Remove"
        tone="danger"
        onConfirm={removeMembers}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete “${l?.name ?? ''}”?`}
        description="Deleting a list never deletes customers."
        confirmLabel="Delete list"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`/lists/${listId}`, { method: 'DELETE' });
            toast.success('List deleted');
            qc.invalidateQueries({ queryKey: ['lists'] });
            navigate({ to: '/lists' });
          } catch (e) {
            setDeleteError(e instanceof ApiError && e.code === 'LIST_IN_USE' ? e.message : errorMessage(e));
            throw e;
          }
        }}
      >
        {deleteError && <Banner tone="danger">{deleteError}</Banner>}
      </ConfirmDialog>
    </div>
  );
}

function ExportListDialog({ open, onOpenChange, listId, count }: { open: boolean; onOpenChange: (v: boolean) => void; listId: string; count: number }) {
  const [format, setFormat] = useState<'CSV' | 'XLSX'>('CSV');
  const exp = useMutation({
    mutationFn: () => api<{ id: string }>(`/lists/${listId}/export`, { body: { format } }),
    onSuccess: () => {
      toast.success('Export started. You’ll find it in Import / Export › Exports.');
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={`Export ${num(count)} member${count === 1 ? '' : 's'}?`}
      description="The file contains names and mobile numbers. The download link expires in 24 hours and the export is written to the audit log."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={exp.isPending} onClick={() => exp.mutate()}>
            <Download />
            Export
          </Button>
        </>
      }
    >
      <Field label="Format">
        {(id) => (
          <Select id={id} value={format} onChange={(e) => setFormat(e.target.value as 'CSV' | 'XLSX')}>
            <option value="CSV">CSV</option>
            <option value="XLSX">Excel (.xlsx)</option>
          </Select>
        )}
      </Field>
    </Dialog>
  );
}

interface CustomerHit {
  id: string;
  code: string;
  fullName: string;
  mobileDisplay: string | null;
  district: string | null;
  state: string | null;
}

/** Static lists: search customers and add the ticked ones. */
function AddCustomersDialog({ open, onOpenChange, listId }: { open: boolean; onOpenChange: (v: boolean) => void; listId: string }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [picked, setPicked] = useState<Record<string, CustomerHit>>({});
  useEffect(() => {
    if (!open) (setQ(''), setDebounced(''), setPicked({}));
  }, [open]);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);
  const hits = useQuery({
    queryKey: ['customers', 'list-add', debounced],
    queryFn: () => api<Page<CustomerHit>>('/customers', { query: { q: debounced, view: 'all', pageSize: 10 } }),
    enabled: open && debounced.length >= 2,
  });
  const add = useMutation({
    mutationFn: () => api<{ added: number; skipped: number }>(`/lists/${listId}/members`, { body: { customerIds: Object.keys(picked) } }),
    onSuccess: (r) => {
      toast.success(`${num(r.added)} added${r.skipped ? `, ${num(r.skipped)} already in the list` : ''}`);
      qc.invalidateQueries({ queryKey: ['lists'] });
      onOpenChange(false);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const count = Object.keys(picked).length;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add customers"
      description="Search by name, mobile or customer ID. Only active customers can be added."
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={add.isPending} onClick={() => add.mutate()} disabledReason={count ? undefined : 'Tick at least one customer.'}>
            Add {count ? num(count) : ''} customer{count === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      <SearchInput autoFocus aria-label="Search customers" placeholder="Search customers" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="mt-3 max-h-72 overflow-y-auto">
        {debounced.length < 2 ? (
          <p className="py-4 text-center text-[13px] text-muted">Type at least 2 characters.</p>
        ) : hits.isError ? (
          <ErrorState error={hits.error} onRetry={() => hits.refetch()} />
        ) : !hits.data ? (
          <LoadingRows rows={4} cols={2} />
        ) : hits.data.items.length === 0 ? (
          <p className="py-4 text-center text-[13px] text-muted">No active customers match.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {hits.data.items.map((c) => (
              <li key={c.id} className="py-2">
                <Checkbox
                  checked={Boolean(picked[c.id])}
                  onCheckedChange={(v) =>
                    setPicked((p) => {
                      const next = { ...p };
                      if (v) next[c.id] = c;
                      else delete next[c.id];
                      return next;
                    })
                  }
                  label={
                    <span className="flex flex-col">
                      <span className="font-semibold">
                        {c.fullName} <span className="font-normal text-muted">· {c.code}</span>
                      </span>
                      <span className="text-[12.5px] text-muted">{[c.mobileDisplay, [c.district, c.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span>
                    </span>
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      {count > 0 && <p className="mt-2 text-[12.5px] text-muted">{num(count)} selected (selections are kept across searches).</p>}
    </Dialog>
  );
}
