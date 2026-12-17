import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { num, pct } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { Button, Card, ConfirmDialog, DataTable, EmptyState, ErrorState, Input, KpiCard, Menu, NameCell, PageHeader, Pagination, SearchInput, StatusBadge, Tabs, toast, type MenuItem } from '@/components/ui';
import { ProviderBanner, canDo, istDateTime, useWaStatus, type CampaignList, type CampaignRow, type CampaignStatus } from './shared';

type Tab = 'all' | 'draft' | 'pending' | 'scheduled' | 'sending' | 'completed' | 'rejected' | 'cancelled' | 'failed';
const TAB_STATUSES: Record<Exclude<Tab, 'all'>, CampaignStatus[]> = {
  draft: ['DRAFT'],
  pending: ['PENDING_APPROVAL'],
  scheduled: ['SCHEDULED', 'APPROVED'],
  sending: ['SENDING', 'PAUSED'],
  completed: ['COMPLETED'],
  rejected: ['REJECTED'],
  cancelled: ['CANCELLED'],
  failed: ['FAILED'],
};
const TAB_LABELS: Record<Tab, string> = {
  all: 'All',
  draft: 'Drafts',
  pending: 'Pending approval',
  scheduled: 'Scheduled',
  sending: 'Sending',
  completed: 'Completed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

interface Search {
  tab?: Tab;
  q?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

function scheduleCell(c: CampaignRow) {
  switch (c.status) {
    case 'SENDING':
    case 'PAUSED':
      return c.startedAt ? `Started ${istDateTime(c.startedAt)}` : '–';
    case 'PENDING_APPROVAL':
    case 'DRAFT':
    case 'REJECTED':
      return c.sendMode === 'SCHEDULED' && c.scheduledAt ? `Requested for ${istDateTime(c.scheduledAt)}` : c.status === 'PENDING_APPROVAL' ? 'As soon as approved' : '–';
    case 'SCHEDULED':
      return istDateTime(c.scheduledAt);
    case 'APPROVED':
      return 'Sending queued';
    case 'COMPLETED':
    case 'FAILED':
    case 'CANCELLED':
      return c.startedAt ? istDateTime(c.startedAt) : '–';
    default:
      return '–';
  }
}

export function CampaignsPage() {
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  // The router parses numeric-looking values as numbers: coerce before use.
  const str = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : String(v));
  const search: Search = { tab: str(raw.tab) as Tab | undefined, q: str(raw.q), from: str(raw.from), to: str(raw.to), page: raw.page ? Number(raw.page) : undefined, pageSize: raw.pageSize ? Number(raw.pageSize) : undefined };
  const navigate = useNavigate();
  const can = useCan();
  const qc = useQueryClient();
  const tab: Tab = search.tab ?? 'all';
  const page = Number(search.page ?? 1);
  const pageSize = Number(search.pageSize ?? 25);
  const [q, setQ] = useState(search.q ?? '');
  const set = (patch: Partial<Search>) =>
    navigate({ to: '/campaigns', search: ((prev: Search) => Object.fromEntries(Object.entries({ ...prev, page: undefined, ...patch }).filter(([, v]) => v !== undefined && v !== '' && v !== 'all'))) as never, replace: true });

  useEffect(() => {
    const t = setTimeout(() => {
      if ((search.q ?? '') !== q.trim()) set({ q: q.trim() || undefined });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const status = tab === 'all' ? undefined : TAB_STATUSES[tab].join(',');
  const list = useQuery({
    queryKey: ['campaigns', { status, q: search.q, from: search.from, to: search.to, page, pageSize }],
    queryFn: () => api<CampaignList>('/campaigns', { query: { status, q: search.q, from: search.from, to: search.to, page, pageSize } }),
    refetchInterval: (qq) => (qq.state.data?.items.some((c) => c.status === 'SENDING' || c.status === 'APPROVED') ? 5000 : false),
  });
  const wa = useWaStatus();
  const counts = list.data?.counts ?? {};
  const countFor = (t: Tab) => (t === 'all' ? Object.values(counts).reduce((a, b) => a + (b ?? 0), 0) : TAB_STATUSES[t].reduce((a, s) => a + (counts[s] ?? 0), 0));

  const [confirm, setConfirm] = useState<{ kind: 'cancel' | 'pause' | 'delete'; row: CampaignRow } | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['campaigns'] });
    qc.invalidateQueries({ queryKey: ['approvals-count'] });
  };
  const duplicate = useMutation({
    mutationFn: (id: string) => api<{ id: string; name: string }>(`/campaigns/${id}/duplicate`, { body: {} }),
    onSuccess: (c) => {
      toast.success(`Draft “${c.name}” created`);
      refresh();
      navigate({ to: '/campaigns/$campaignId/edit', params: { campaignId: c.id } });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const runConfirm = async () => {
    if (!confirm) return;
    const { kind, row } = confirm;
    try {
      if (kind === 'delete') await api(`/campaigns/${row.id}`, { method: 'DELETE' });
      else await api(`/campaigns/${row.id}/${kind}`, { body: {} });
      toast.success(kind === 'cancel' ? 'Campaign cancelled' : kind === 'pause' ? 'Campaign paused' : 'Draft deleted');
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
      throw e;
    }
  };

  const columns = useMemo<ColumnDef<CampaignRow>[]>(
    () => [
      {
        id: 'name',
        header: 'Campaign',
        cell: ({ row: { original: c } }) => <NameCell title={c.name} sub={`Template: ${c.templateName ?? '–'}`} onClick={() => navigate({ to: '/campaigns/$campaignId', params: { campaignId: c.id } })} />,
        meta: { width: '30%' },
      },
      {
        id: 'audience',
        header: 'Audience',
        cell: ({ row: { original: c } }) => (
          <div>
            <div className="max-w-64 truncate">{c.audienceLabel}</div>
            <div className="text-[12.5px] text-muted">{c.eligible === null ? '– eligible' : `${num(c.eligible)} eligible`}</div>
          </div>
        ),
      },
      { id: 'status', header: 'Status', cell: ({ row: { original: c } }) => <StatusBadge status={c.status} /> },
      { id: 'schedule', header: 'Schedule', cell: ({ row: { original: c } }) => <span className="text-[13px]">{scheduleCell(c)}</span> },
      { id: 'delivered', header: 'Delivered', meta: { align: 'right' }, cell: ({ row: { original: c } }) => <span className="tabular-nums">{c.results ? num(c.results.delivered) : '–'}</span> },
      { id: 'read', header: 'Read', meta: { align: 'right' }, cell: ({ row: { original: c } }) => <span className="tabular-nums">{c.results ? num(c.results.read) : '–'}</span> },
      { id: 'failed', header: 'Failed', meta: { align: 'right' }, cell: ({ row: { original: c } }) => <span className="tabular-nums">{c.results ? num(c.results.failed) : '–'}</span> },
      {
        id: 'actions',
        header: '',
        meta: { width: '52px', align: 'right' },
        cell: ({ row: { original: c } }) => {
          const items: MenuItem[] = [
            { label: 'View', onSelect: () => navigate({ to: '/campaigns/$campaignId', params: { campaignId: c.id } }) },
            { label: 'Edit', onSelect: () => navigate({ to: '/campaigns/$campaignId/edit', params: { campaignId: c.id } }), hidden: !canDo(c.status, 'edit') || !can(P.CAMPAIGNS_PREPARE) },
            { label: 'Duplicate', onSelect: () => duplicate.mutate(c.id), hidden: !can(P.CAMPAIGNS_PREPARE) },
            { label: 'Pause sending', onSelect: () => setConfirm({ kind: 'pause', row: c }), hidden: !canDo(c.status, 'pause') || !can(P.CAMPAIGNS_CANCEL) },
            {
              label: c.status === 'SCHEDULED' ? 'Cancel scheduled' : c.status === 'SENDING' ? 'Cancel remaining' : 'Cancel campaign',
              onSelect: () => setConfirm({ kind: 'cancel', row: c }),
              danger: true,
              hidden: !canDo(c.status, 'cancel') || !can(P.CAMPAIGNS_CANCEL),
            },
            { label: 'Delete draft', onSelect: () => setConfirm({ kind: 'delete', row: c }), danger: true, hidden: !canDo(c.status, 'delete') || !!c.results || !can(P.CAMPAIGNS_PREPARE) },
          ];
          return (
            <div onClick={(e) => e.stopPropagation()}>
              <Menu items={items} label={`Actions for ${c.name}`} />
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [can],
  );

  const m = list.data?.thisMonth;
  const tabs = (Object.keys(TAB_LABELS) as Tab[]).filter((t) => t !== 'failed' || countFor('failed') > 0).map((t) => ({ value: t, label: TAB_LABELS[t], count: list.data ? countFor(t) : undefined }));
  const filtered = Boolean(search.q || search.from || search.to || tab !== 'all');

  return (
    <div>
      <PageHeader
        title="WhatsApp campaigns"
        subtitle="Targeted campaigns through the official WhatsApp Business Platform, using approved templates only."
        actions={
          <>
            <Button asChild>
              <Link to="/campaigns/templates">
                <ShieldCheck />
                Templates and compliance
              </Link>
            </Button>
            {can(P.CAMPAIGNS_PREPARE) && (
              <Button variant="primary" asChild>
                <Link to="/campaigns/new">
                  <Plus />
                  New campaign
                </Link>
              </Button>
            )}
          </>
        }
      />
      <ProviderBanner className="mb-4" />
      {list.data && list.data.pendingApproval > 0 && can(P.CAMPAIGNS_APPROVE) && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-[10px] border border-line bg-warn px-4 py-2.5 text-[13.5px] text-warn-ink">
          <span>
            {num(list.data.pendingApproval)} campaign{list.data.pendingApproval === 1 ? ' is' : 's are'} waiting for approval.
          </span>
          <Link to="/campaigns/approvals" className="link font-semibold">
            Review approvals
          </Link>
        </div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <KpiCard label="Messages this month" value={m ? num(m.messagesSent) : '–'} sub="Charged per delivered marketing template" />
        <KpiCard label="Delivery rate" value={m ? pct(m.deliveryRate) : '–'} sub={m?.messagesSent ? `${num(m.delivered)} delivered` : 'No messages sent this month'} />
        <KpiCard label="Read rate" value={m ? pct(m.readRate) : '–'} sub={m?.delivered ? `${num(m.read)} read` : 'Of delivered messages'} />
        <KpiCard label="Opt-outs this month" value={m ? num(m.optOuts) : '–'} sub={m && m.failed > 0 ? `${num(m.failed)} messages failed this month` : 'STOP replies and recorded opt-outs'} subTone={m && m.failed > 0 ? 'red' : 'muted'} />
        <KpiCard
          label="Number quality"
          value={wa.data?.connected ? (wa.data.qualityRating ?? 'Unknown') : 'Not connected'}
          sub={wa.data?.connected ? `From provider${wa.data.displayNumber ? ` · ${wa.data.displayNumber}` : ''}` : 'Connect WhatsApp in Settings'}
        />
      </div>

      <Card>
        <Tabs items={tabs} value={tab} onChange={(t) => set({ tab: t })} className="px-4 pt-1" />
        <div className="flex flex-wrap items-end gap-2 border-b border-line p-4">
          <SearchInput aria-label="Search campaigns" placeholder="Search campaigns" value={q} onChange={(e) => setQ(e.target.value)} className="w-72 max-w-full" />
          <label className="flex flex-col gap-1 text-[12.5px] text-muted">
            Created from
            <Input type="date" value={search.from ?? ''} max={search.to} onChange={(e) => set({ from: e.target.value || undefined })} className="w-40" />
          </label>
          <label className="flex flex-col gap-1 text-[12.5px] text-muted">
            to
            <Input type="date" value={search.to ?? ''} min={search.from} onChange={(e) => set({ to: e.target.value || undefined })} className="w-40" />
          </label>
          {(search.q || search.from || search.to) && (
            <Button
              variant="ghost"
              onClick={() => {
                setQ('');
                set({ q: undefined, from: undefined, to: undefined });
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : (
          <>
            <DataTable
              data={list.data?.items ?? []}
              columns={columns}
              loading={list.isLoading}
              getRowId={(r) => r.id}
              onRowClick={(r) => navigate({ to: '/campaigns/$campaignId', params: { campaignId: r.id } })}
              minWidth={980}
              empty={
                filtered ? (
                  <EmptyState title="No campaigns match these filters">Try another tab or clear the search.</EmptyState>
                ) : (
                  <EmptyState
                    title="No campaigns yet"
                    action={
                      can(P.CAMPAIGNS_PREPARE) && (
                        <Button variant="primary" asChild>
                          <Link to="/campaigns/new">New campaign</Link>
                        </Button>
                      )
                    }
                  >
                    Create your first campaign from a saved list or segment.
                  </EmptyState>
                )
              }
            />
            {list.data && list.data.total > 0 && (
              <div className="border-t border-line px-4 py-3">
                <Pagination page={page} pageSize={pageSize} total={list.data.total} onPage={(p) => set({ page: p })} onPageSize={(n) => set({ pageSize: n })} />
              </div>
            )}
          </>
        )}
      </Card>

      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(v) => !v && setConfirm(null)}
        title={
          confirm?.kind === 'pause' ? `Pause “${confirm.row.name}”?` : confirm?.kind === 'delete' ? `Delete draft “${confirm?.row.name}”?` : `Cancel “${confirm?.row.name}”?`
        }
        description={
          confirm?.kind === 'pause'
            ? 'Messages not yet sent stay queued until the campaign is resumed.'
            : confirm?.kind === 'delete'
              ? 'The draft is removed. This is recorded in the audit log.'
              : confirm?.row.status === 'SCHEDULED'
                ? `It will not be sent on ${istDateTime(confirm.row.scheduledAt)}. You can duplicate it later to send again.`
                : confirm?.row.status === 'SENDING' || confirm?.row.status === 'PAUSED'
                  ? 'Messages already sent cannot be recalled. Queued messages will not be sent.'
                  : 'It will not be sent. You can duplicate it later to send again.'
        }
        cancelLabel="Keep campaign"
        confirmLabel={confirm?.kind === 'pause' ? 'Pause sending' : confirm?.kind === 'delete' ? 'Delete draft' : 'Cancel campaign'}
        tone={confirm?.kind === 'pause' ? 'primary' : 'danger'}
        onConfirm={runConfirm}
      />
    </div>
  );
}
