import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { ColumnDef } from '@tanstack/react-table';
import { ExternalLink, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { date, dateTime, num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Banner, Button, Card, ConfirmDialog, DataTable, Dialog, EmptyState, ErrorState, Field, Input, Menu, PageHeader, Pagination, SearchInput, Select, StatusBadge, Tabs, toast } from '@/components/ui';
import { NewListDialog } from './NewListDialog';

export interface ListRow {
  id: string;
  name: string;
  type: 'STATIC' | 'DYNAMIC';
  source: string;
  segment: { id: string; name: string } | null;
  memberCount: number;
  eligibleCount: number;
  lastRefreshedAt: string | null;
  owner: string | null;
  createdAt: string;
}
interface ListsResponse extends Page<ListRow> {
  counts: { all: number; static: number; dynamic: number };
  owners: { id: string; name: string | null }[];
}

type TypeTab = 'all' | 'static' | 'dynamic';

export function ListsPage() {
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  const str = (k: string) => (raw[k] === undefined || raw[k] === null ? '' : String(raw[k]));
  const tab: TypeTab = (['static', 'dynamic'].includes(str('type')) ? str('type') : 'all') as TypeTab;
  const owner = str('owner');
  const page = Math.max(1, Number(str('page')) || 1);
  const pageSize = Number(str('pageSize')) || 25;
  const qParam = str('q');
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const canEdit = can(P.LISTS_EDIT);

  const setSearch = (patch: Record<string, string | number | undefined>) =>
    navigate({ to: '/lists', search: ((prev: Record<string, unknown>) => {
      const next: Record<string, unknown> = { ...prev, ...patch };
      for (const k of Object.keys(next)) if (next[k] === '' || next[k] === undefined || (k === 'page' && next[k] === 1)) delete next[k];
      return next;
    }) as never, replace: true });

  const [q, setQ] = useState(qParam);
  useEffect(() => setQ(qParam), [qParam]);
  useEffect(() => {
    const t = setTimeout(() => q !== qParam && setSearch({ q, page: 1 }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const lists = useQuery({
    queryKey: ['lists', 'index', tab, owner, qParam, page, pageSize],
    queryFn: () => api<ListsResponse>('/lists', { query: { type: tab === 'all' ? undefined : tab.toUpperCase(), ownerId: owner || undefined, q: qParam || undefined, page, pageSize } }),
    placeholderData: keepPreviousData,
  });

  const [newOpen, setNewOpen] = useState(false);
  const [renaming, setRenaming] = useState<ListRow | null>(null);
  const [deleting, setDeleting] = useState<ListRow | null>(null);
  const [deleteError, setDeleteError] = useState<string>();

  const refresh = useMutation({
    mutationFn: (l: ListRow) => api<{ before: number; after: number; delta: number }>(`/lists/${l.id}/refresh`, { body: {} }),
    onSuccess: (r) => {
      toast.success(`Refreshed: ${num(r.before)} → ${num(r.after)} (${r.delta >= 0 ? '+' : ''}${num(r.delta)})`);
      qc.invalidateQueries({ queryKey: ['lists'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const columns = useMemo<ColumnDef<ListRow>[]>(
    () => [
      {
        id: 'name',
        header: 'List',
        cell: ({ row: { original: l } }) => (
          <div className="min-w-0">
            <Link to="/lists/$listId" params={{ listId: l.id }} className="link font-semibold">
              {l.name}
            </Link>
            <div className="truncate text-[12.5px] text-muted">{l.source}</div>
          </div>
        ),
      },
      { id: 'type', header: 'Type', cell: ({ row }) => <StatusBadge status={row.original.type} /> },
      { id: 'members', header: 'Members', meta: { align: 'right' }, cell: ({ row }) => <span className="tabular-nums">{num(row.original.memberCount)}</span> },
      { id: 'eligible', header: 'Eligible', meta: { align: 'right' }, cell: ({ row }) => <span className="tabular-nums">{num(row.original.eligibleCount)}</span> },
      {
        id: 'refreshed',
        header: 'Last refreshed',
        cell: ({ row: { original: l } }) => <span className="whitespace-nowrap">{l.type === 'STATIC' ? `Fixed ${date(l.createdAt)}` : l.lastRefreshedAt ? dateTime(l.lastRefreshedAt, true) : '–'}</span>,
      },
      { id: 'owner', header: 'Owner', cell: ({ row }) => row.original.owner ?? '–' },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        meta: { width: '56px', align: 'right' },
        cell: ({ row: { original: l } }) => (
          <Menu
            label={`Actions for ${l.name}`}
            items={[
              { label: 'Open', icon: <ExternalLink />, onSelect: () => navigate({ to: '/lists/$listId', params: { listId: l.id } }) },
              { label: 'Refresh now', icon: <RefreshCw />, onSelect: () => refresh.mutate(l), hidden: !canEdit || l.type !== 'DYNAMIC' },
              { label: 'Rename', icon: <Pencil />, onSelect: () => setRenaming(l), hidden: !canEdit },
              { label: 'Delete', icon: <Trash2 />, danger: true, onSelect: () => (setDeleteError(undefined), setDeleting(l)), hidden: !canEdit },
            ]}
          />
        ),
      },
    ],
    [canEdit, navigate, refresh],
  );

  const data = lists.data;
  const noListsAtAll = data && data.counts.all === 0;

  return (
    <div>
      <PageHeader
        title="Lists"
        subtitle="Reusable customer lists for campaigns. Static lists keep their members; dynamic lists refresh from saved rules."
        actions={
          <Button variant="primary" onClick={() => setNewOpen(true)} disabledReason={canEdit ? undefined : 'Your role cannot create lists.'}>
            <Plus />
            New list
          </Button>
        }
      />
      <Tabs
        className="mb-4"
        items={[
          { value: 'all' as TypeTab, label: 'All', count: data?.counts.all },
          { value: 'static' as TypeTab, label: 'Static', count: data?.counts.static },
          { value: 'dynamic' as TypeTab, label: 'Dynamic', count: data?.counts.dynamic },
        ]}
        value={tab}
        onChange={(v) => setSearch({ type: v === 'all' ? undefined : v, page: 1 })}
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput aria-label="Search lists" placeholder="Search lists" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-72" />
        <Select aria-label="Owner" value={owner} onChange={(e) => setSearch({ owner: e.target.value, page: 1 })} className="w-48">
          <option value="">Owner: Any</option>
          {(data?.owners ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.name ?? 'Unknown'}
            </option>
          ))}
        </Select>
      </div>
      <Card>
        {lists.isError ? (
          <ErrorState error={lists.error} onRetry={() => lists.refetch()} />
        ) : noListsAtAll ? (
          <EmptyState
            title="No lists yet"
            action={
              canEdit ? (
                <Button variant="primary" onClick={() => setNewOpen(true)}>
                  <Plus />
                  New list
                </Button>
              ) : undefined
            }
          >
            Save a filtered set of customers as a list, then use it as a campaign audience.
          </EmptyState>
        ) : (
          <>
            <DataTable data={data?.items ?? []} columns={columns} loading={!data} getRowId={(l) => l.id} empty={<EmptyState title="No lists match">Clear the search or choose another type.</EmptyState>} minWidth={860} />
            {data && data.total > 0 && (
              <div className="border-t border-line px-4 py-3">
                <Pagination page={page} pageSize={pageSize} total={data.total} onPage={(p) => setSearch({ page: p })} onPageSize={(n) => setSearch({ pageSize: n, page: 1 })} label="lists" />
              </div>
            )}
          </>
        )}
      </Card>
      <p className="mt-3 text-[12.5px] text-muted">Eligible = members who can receive WhatsApp campaigns now: duplicates removed, opted-out, suppressed, unverified-consent and invalid mobiles excluded.</p>

      <NewListDialog open={newOpen} onOpenChange={setNewOpen} />
      <RenameListDialog list={renaming} onClose={() => setRenaming(null)} />
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(v) => !v && setDeleting(null)}
        title={`Delete “${deleting?.name ?? ''}”?`}
        description="Deleting a list never deletes customers."
        confirmLabel="Delete list"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`/lists/${deleting!.id}`, { method: 'DELETE' });
            toast.success('List deleted');
            qc.invalidateQueries({ queryKey: ['lists'] });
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

export function RenameListDialog({ list, onClose }: { list: { id: string; name: string } | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState<string>();
  useEffect(() => {
    setName(list?.name ?? '');
    setError(undefined);
  }, [list]);
  const save = useMutation({
    mutationFn: () => api(`/lists/${list!.id}`, { method: 'PUT', body: { name: name.trim() } }),
    onSuccess: () => {
      toast.success('List renamed');
      qc.invalidateQueries({ queryKey: ['lists'] });
      onClose();
    },
    onError: (e) => (e instanceof ApiError && e.fieldError('name') ? setError(e.fieldError('name')) : toast.error(errorMessage(e))),
  });
  const submit = () => (name.trim() ? save.mutate() : setError('Enter a list name'));
  return (
    <Dialog
      open={Boolean(list)}
      onOpenChange={(v) => !v && onClose()}
      title="Rename list"
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            Save
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label="List name" required error={error}>
          {(id) => <Input id={id} value={name} maxLength={200} autoFocus onChange={(e) => (setName(e.target.value), setError(undefined))} aria-invalid={Boolean(error)} />}
        </Field>
      </form>
    </Dialog>
  );
}
