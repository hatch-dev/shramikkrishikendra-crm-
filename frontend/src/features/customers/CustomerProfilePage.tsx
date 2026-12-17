import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Eraser, FileText, ListPlus, Pencil, RotateCcw, UserX } from 'lucide-react';
import { api, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { date, dateTime, money, num } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Badge, Banner, Button, Card, CardBody, CardHeader, Chip, DefinitionList, Dialog, EmptyState, ErrorState, KpiCard, LoadingRows, Menu, PageHeader, Pagination, type MenuItem, Skeleton, StatusBadge, Tabs, Textarea, toast } from '@/components/ui';
import { AddNoteDialog, AddToListDialog, ArchiveDialog, ConsentDialog, EraseDialog, useFacets, type CustomerDetail } from './shared';

interface OrderRow {
  id: string;
  number: string;
  placedAt: string;
  status: string;
  total: number;
  refundTotal: number;
  quantity: number;
  products: string;
}
interface CampaignRow {
  campaignId: string;
  campaign: string;
  template: string | null;
  sentAt: string;
  status: string;
  failureReason: string | null;
}
interface Note {
  id: string;
  body: string;
  createdAt: string;
  author: { name: string } | null;
}
interface Activity {
  events: { at: string; action: string; by: string | null; details: string | null }[];
  consents: { id: string; status: string; source: string | null; evidence: string | null; reason: string | null; recordedAt: string }[];
}

type Tab = 'overview' | 'orders' | 'notes' | 'campaigns' | 'activity';

export function CustomerProfilePage() {
  const { customerId } = useParams({ strict: false }) as { customerId: string };
  const can = useCan();
  const [tab, setTab] = useState<Tab>('overview');
  const [dialog, setDialog] = useState<null | 'archive' | 'note' | 'list' | 'opt-out' | 'consent' | 'merges' | 'erase'>(null);
  const qc = useQueryClient();

  const c = useQuery({ queryKey: ['customers', customerId], queryFn: () => api<CustomerDetail>(`/customers/${customerId}`) });
  const restore = useMutation({
    mutationFn: () => api(`/customers/${customerId}/restore`, { body: {} }),
    onSuccess: () => {
      toast.success('Customer restored');
      qc.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (c.isError) {
    return (
      <div>
        <PageHeader title="Customer" crumbs={[{ label: 'Customers', to: '/customers' }, { label: 'Not found' }]} />
        <Card>
          <ErrorState error={c.error} onRetry={() => c.refetch()} />
        </Card>
      </div>
    );
  }
  const d = c.data;
  if (!d) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-64" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-20" />
          ))}
        </div>
        <Card>
          <LoadingRows rows={6} />
        </Card>
      </div>
    );
  }

  const active = d.status === 'ACTIVE';
  const erased = d.archiveReason === 'Personal data erased';
  const moreItems: MenuItem[] = [

            { label: 'Record opt-out', icon: <UserX />, onSelect: () => setDialog('opt-out'), hidden: !can(P.CUSTOMERS_CONSENT) || d.consentStatus === 'OPTED_OUT' || d.status === 'MERGED' || erased },
            { label: 'Archive', icon: <Archive />, danger: true, onSelect: () => setDialog('archive'), hidden: !can(P.CUSTOMERS_ARCHIVE) || !active },
            { label: 'Restore', icon: <RotateCcw />, onSelect: () => restore.mutate(), hidden: !can(P.CUSTOMERS_ARCHIVE) || d.status !== 'ARCHIVED' || erased },
            { label: 'Erase personal data', icon: <Eraser />, danger: true, onSelect: () => setDialog('erase'), hidden: !can(P.CUSTOMERS_ARCHIVE) || !can(P.COMPLIANCE_MANAGE) || d.status === 'MERGED' || erased },
  ];
  const editable = active && can(P.CUSTOMERS_EDIT);
  const assigned = d.assignedTo ? ` · Assigned to ${d.assignedTo.name}` : '';

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'Customers', to: '/customers' }, { label: d.fullName }]}
        title={d.fullName}
        badges={
          <>
            <StatusBadge status={d.lifecycle.state} />
            {d.lifecycle.isNew && <StatusBadge status="NEW" />}
            {d.lifecycle.isRepeat && <StatusBadge status="REPEAT" />}
            <StatusBadge status={d.consentStatus} />
            {d.suppressed && <StatusBadge status="SUPPRESSED" />}
            <span className="text-[13px] text-muted">
              {d.code} · Source: {d.sourceLabel}
              {assigned}
            </span>
          </>
        }
      />
      <div className="-mt-2 mb-5 flex flex-wrap items-center gap-2">
        {can(P.CUSTOMERS_NOTES) && (
          <Button onClick={() => setDialog('note')} disabled={d.status === 'MERGED'}>
            <FileText />
            Add note
          </Button>
        )}
        {can(P.LISTS_EDIT) && active && (
          <Button onClick={() => setDialog('list')}>
            <ListPlus />
            Add to list
          </Button>
        )}
        {editable && (
          <Button variant="primary" asChild>
            <Link to="/customers/$customerId/edit" params={{ customerId }}>
              <Pencil />
              Edit
            </Link>
          </Button>
        )}
        {moreItems.some((i) => !i.hidden) && <Menu label="More actions" items={moreItems} />}
      </div>

      <div className="mb-4 flex flex-col gap-3">
        {d.status === 'ARCHIVED' && erased && (
          <Banner tone="warning" title="Personal data erased.">
            Erased {date(d.archivedAt)}
            {d.archivedByName ? ` by ${d.archivedByName}` : ''}. Orders are kept with personal fields removed for sales reports.
          </Banner>
        )}
        {d.status === 'ARCHIVED' && !erased && (
          <Banner
            tone="warning"
            title="This customer is archived."
            action={
              can(P.CUSTOMERS_ARCHIVE) && (
                <Button size="sm" onClick={() => restore.mutate()} loading={restore.isPending}>
                  Restore
                </Button>
              )
            }
          >
            Archived {date(d.archivedAt)}
            {d.archivedByName ? ` by ${d.archivedByName}` : ''}.{d.archiveReason ? ` Reason: ${d.archiveReason}` : ''}
          </Banner>
        )}
        {d.status === 'MERGED' && d.mergedInto && (
          <Banner tone="info" title="This profile was merged." action={<Link to="/customers/$customerId" params={{ customerId: d.mergedInto.id }} className="link text-[13px]">Open {d.mergedInto.code}</Link>}>
            It was merged into {d.mergedInto.fullName} ({d.mergedInto.code}) and can no longer be edited.
          </Banner>
        )}
        {d.merges.length > 0 && (
          <Banner tone="info" action={<button type="button" className="link text-[13px]" onClick={() => setDialog('merges')}>See merge record</button>}>
            {d.merges.length === 1 ? '1 profile was' : `${d.merges.length} profiles were`} merged into this one on {date(d.merges[0]!.at)}.
          </Banner>
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <KpiCard label="Total spend" value={money(d.totalSpend)} />
            <KpiCard label="Orders" value={num(d.orderCount)} />
            <KpiCard label="Average order" value={d.orderCount ? money(d.averageOrder) : '–'} />
            <KpiCard label="First purchase" value={<span className="whitespace-normal">{d.firstOrderAt ? date(d.firstOrderAt) : '–'}</span>} />
            <KpiCard label="Last purchase" value={<span className="whitespace-normal">{d.lastOrderAt ? date(d.lastOrderAt) : '–'}</span>} />
          </div>

          <Tabs<Tab>
            value={tab}
            onChange={setTab}
            items={[
              { value: 'overview', label: 'Overview' },
              { value: 'orders', label: 'Orders', count: d.counts.orders },
              { value: 'notes', label: 'Notes', count: d.counts.notes },
              { value: 'campaigns', label: 'Campaign history', count: d.counts.recipients },
              { value: 'activity', label: 'Activity' },
            ]}
          />

          {tab === 'overview' && (
            <>
              <OrdersCard customer={d} limit={4} onViewAll={() => setTab('orders')} />
              <CampaignsCard customerId={customerId} limit={3} onViewAll={() => setTab('campaigns')} />
              <NotesCard customer={d} limit={3} onViewAll={() => setTab('notes')} />
            </>
          )}
          {tab === 'orders' && <OrdersCard customer={d} />}
          {tab === 'notes' && <NotesCard customer={d} />}
          {tab === 'campaigns' && <CampaignsCard customerId={customerId} />}
          {tab === 'activity' && <ActivityCard customer={d} />}
        </div>

        <div className="flex flex-col gap-4">
          <SideCard title="Identity" editTo={editable ? customerId : undefined}>
            <DefinitionList
              rows={[
                [
                  'Mobile',
                  d.mobileDisplay ? (
                    <span className="flex flex-wrap items-center gap-1.5">
                      {d.mobileDisplay}
                      {d.mobileValid ? <Badge tone="green" dot={false}>Valid</Badge> : <Badge tone="red" dot={false}>Invalid</Badge>}
                    </span>
                  ) : (
                    '–'
                  ),
                ],
                ['Email', d.email ?? '–'],
                ['Source', d.sourceLabel],
                ...(d.wooCustomerId ? ([['Woo customer ID', `#${d.wooCustomerId}`]] as [string, string][]) : []),
                ['Created', date(d.createdAt)],
              ]}
            />
          </SideCard>
          <SideCard title="Location" editTo={editable ? customerId : undefined}>
            <DefinitionList
              rows={[
                ['Address', d.address ?? '–'],
                ['City', d.city ?? '–'],
                ['District', d.district ?? '–'],
                ['State', d.state ?? '–'],
                ['PIN code', d.pincode ?? '–'],
                ['Country', d.country ?? 'India'],
              ]}
            />
          </SideCard>
          <ClassificationCard customer={d} />
          <SideCard title="Marketing and consent">
            <DefinitionList
              rows={[
                ['Consent', <StatusBadge key="c" status={d.consentStatus} />],
                ['Recorded', d.consentAt || d.consentSource ? [d.consentAt ? date(d.consentAt) : null, d.consentSource].filter(Boolean).join(' · ') : '–'],
                ['Evidence', d.consentEvidence ?? '–'],
                ['Opt-out', d.optedOutAt ? `Yes · ${date(d.optedOutAt)}${d.optOutReason ? ` · ${d.optOutReason}` : ''}` : 'No'],
                ['Suppressed', d.suppressed ? `Yes · ${date(d.suppressed.at)}${d.suppressed.reason ? ` · ${d.suppressed.reason}` : ''}` : 'No'],
              ]}
            />
            {can(P.CUSTOMERS_CONSENT) && d.status !== 'MERGED' && (
              <div className="mt-4 flex flex-wrap gap-2">
                {d.consentStatus !== 'OPTED_OUT' && (
                  <Button size="sm" onClick={() => setDialog('opt-out')}>
                    Record opt-out
                  </Button>
                )}
                <Button size="sm" onClick={() => setDialog('consent')}>
                  Update consent
                </Button>
              </div>
            )}
          </SideCard>
        </div>
      </div>

      <ArchiveDialog open={dialog === 'archive'} onOpenChange={(v) => !v && setDialog(null)} ids={[customerId]} name={d.fullName} />
      <AddNoteDialog open={dialog === 'note'} onOpenChange={(v) => !v && setDialog(null)} customerId={customerId} name={d.fullName} />
      <AddToListDialog open={dialog === 'list'} onOpenChange={(v) => !v && setDialog(null)} ids={[customerId]} />
      <EraseDialog open={dialog === 'erase'} onOpenChange={(v) => !v && setDialog(null)} customer={d} />
      <ConsentDialog open={dialog === 'opt-out'} onOpenChange={(v) => !v && setDialog(null)} customer={d} mode="opt-out" />
      <ConsentDialog open={dialog === 'consent'} onOpenChange={(v) => !v && setDialog(null)} customer={d} mode="update" />
      <Dialog open={dialog === 'merges'} onOpenChange={(v) => !v && setDialog(null)} title="Merge record" description="Merges are not reversible. The merged profile is kept, closed as merged, with a snapshot of its data." size="lg">
        <div className="flex flex-col gap-3">
          {d.merges.map((m) => {
            const s = m.snapshot as { code?: string; fullName?: string; mobile?: string; email?: string; source?: string };
            return (
              <div key={m.id} className="rounded-[10px] border border-line p-3 text-[13.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link to="/customers/$customerId" params={{ customerId: m.mergedId }} className="link" onClick={() => setDialog(null)}>
                    {s.code ?? 'Merged profile'} {s.fullName ?? ''}
                  </Link>
                  <span className="text-muted">{dateTime(m.at, true)}</span>
                </div>
                <p className="mt-1 text-muted">{[s.mobile, s.email].filter(Boolean).join(' · ') || 'No contact details'}</p>
              </div>
            );
          })}
        </div>
      </Dialog>
    </div>
  );
}

function SideCard({ title, editTo, children }: { title: string; editTo?: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader
        title={title}
        action={
          editTo && (
            <Button size="icon-sm" asChild aria-label={`Edit ${title.toLowerCase()}`}>
              <Link to="/customers/$customerId/edit" params={{ customerId: editTo }}>
                <Pencil />
              </Link>
            </Button>
          )
        }
      />
      <CardBody>{children}</CardBody>
    </Card>
  );
}

function OrdersCard({ customer, limit, onViewAll }: { customer: CustomerDetail; limit?: number; onViewAll?: () => void }) {
  const can = useCan();
  const [page, setPage] = useState(1);
  const pageSize = limit ?? 25;
  const q = useQuery({
    queryKey: ['customers', customer.id, 'orders', page, pageSize],
    queryFn: () => api<Page<OrderRow>>(`/customers/${customer.id}/orders`, { query: { page, pageSize } }),
    enabled: can(P.ORDERS_VIEW),
  });
  if (!can(P.ORDERS_VIEW)) return null;
  const empty = customer.source === 'EXCEL_IMPORT' ? 'This customer came from an Excel import and has no WooCommerce orders linked.' : 'No WooCommerce orders are linked to this customer.';
  return (
    <Card>
      <CardHeader title="Order history" subtitle="Synced from WooCommerce. Read-only." />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <LoadingRows rows={3} cols={5} />
        ) : q.data.total === 0 ? (
          <EmptyState title="No orders yet">{empty}</EmptyState>
        ) : (
          <>
            <SimpleTable
              head={['Order', 'Date', 'Products', ['Qty', 'right'], ['Total', 'right'], 'Status']}
              rows={q.data.items.map((o) => [
                <Link key="n" to="/orders" search={{ order: o.id } as never} className="link">
                  #{o.number}
                </Link>,
                <span key="d" className="whitespace-nowrap">{date(o.placedAt)}</span>,
                <span key="p" className="block max-w-72">{o.products || '–'}</span>,
                num(o.quantity),
                <span key="t">
                  {money(o.total)}
                  {Number(o.refundTotal) > 0 && <span className="block text-[12px] text-danger">−{money(o.refundTotal)} refunded</span>}
                </span>,
                <StatusBadge key="s" status={o.status} />,
              ])}
            />
            {limit && q.data.total > limit ? (
              <button type="button" className="link mt-3 text-[13.5px]" onClick={onViewAll}>
                View all {num(q.data.total)} orders
              </button>
            ) : !limit && q.data.total > pageSize ? (
              <Pagination page={page} pageSize={pageSize} total={q.data.total} onPage={setPage} />
            ) : null}
          </>
        )}
      </CardBody>
    </Card>
  );
}

function CampaignsCard({ customerId, limit, onViewAll }: { customerId: string; limit?: number; onViewAll?: () => void }) {
  const q = useQuery({ queryKey: ['customers', customerId, 'campaigns'], queryFn: () => api<CampaignRow[]>(`/customers/${customerId}/campaigns`) });
  const rows = limit ? q.data?.slice(0, limit) : q.data;
  return (
    <Card>
      <CardHeader title="Campaign history" />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !rows ? (
          <LoadingRows rows={3} cols={4} />
        ) : rows.length === 0 ? (
          <EmptyState title="No campaigns yet">This customer has not been sent any WhatsApp campaign.</EmptyState>
        ) : (
          <>
            <SimpleTable
              head={['Campaign', 'Sent', 'Status', 'Template']}
              rows={rows.map((r) => [
                <Link key="c" to="/campaigns/$campaignId" params={{ campaignId: r.campaignId }} className="link">
                  {r.campaign}
                </Link>,
                <span key="s" className="whitespace-nowrap">{dateTime(r.sentAt, true)}</span>,
                <span key="st" title={r.failureReason ?? undefined}>
                  <StatusBadge status={r.status} />
                </span>,
                r.template ?? '–',
              ])}
            />
            {limit && (q.data?.length ?? 0) > limit && (
              <button type="button" className="link mt-3 text-[13.5px]" onClick={onViewAll}>
                View all {num(q.data!.length)} campaigns
              </button>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}

function NotesCard({ customer, limit, onViewAll }: { customer: CustomerDetail; limit?: number; onViewAll?: () => void }) {
  const can = useCan();
  const qc = useQueryClient();
  const [body, setBody] = useState('');
  const q = useQuery({ queryKey: ['customers', customer.id, 'notes'], queryFn: () => api<Note[]>(`/customers/${customer.id}/notes`) });
  const add = useMutation({
    mutationFn: () => api(`/customers/${customer.id}/notes`, { body: { body } }),
    onSuccess: () => {
      setBody('');
      toast.success('Note added');
      qc.invalidateQueries({ queryKey: ['customers', customer.id] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const notes = limit ? q.data?.slice(0, limit) : q.data;
  return (
    <Card>
      <CardHeader title="Internal notes" />
      <CardBody>
        {can(P.CUSTOMERS_NOTES) && customer.status !== 'MERGED' && (
          <div className="mb-4 flex flex-col gap-2">
            <label htmlFor={`note-${customer.id}`} className="text-label font-semibold">
              Add an internal note
            </label>
            <Textarea id={`note-${customer.id}`} placeholder="Visible to staff only. Customers never see notes." value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} rows={2} />
            <div className="flex justify-end">
              <Button variant="primary" size="sm" loading={add.isPending} disabled={!body.trim()} onClick={() => add.mutate()}>
                Save note
              </Button>
            </div>
          </div>
        )}
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !notes ? (
          <LoadingRows rows={2} cols={2} />
        ) : notes.length === 0 ? (
          <p className="text-[13.5px] text-muted">No notes yet.</p>
        ) : (
          <ul className="flex flex-col">
            {notes.map((n) => (
              <li key={n.id} className="border-t border-line py-3 first:border-t-0 first:pt-0">
                <p className="text-[12.5px]">
                  <span className="font-semibold text-text">{n.author?.name ?? 'System'}</span> <span className="text-muted">{dateTime(n.createdAt, true)}</span>
                </p>
                <p className="mt-1 whitespace-pre-wrap text-[13.5px]">{n.body}</p>
              </li>
            ))}
          </ul>
        )}
        {limit && (q.data?.length ?? 0) > limit && (
          <button type="button" className="link mt-2 text-[13.5px]" onClick={onViewAll}>
            View all {num(q.data!.length)} notes
          </button>
        )}
      </CardBody>
    </Card>
  );
}

function ActivityCard({ customer }: { customer: CustomerDetail }) {
  const q = useQuery({ queryKey: ['customers', customer.id, 'activity'], queryFn: () => api<Activity>(`/customers/${customer.id}/activity`) });
  return (
    <>
      <Card>
        <CardHeader title="Activity" subtitle="Changes to this profile from the audit log." />
        <CardBody>
          {q.isError ? (
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          ) : !q.data ? (
            <LoadingRows rows={4} cols={3} />
          ) : q.data.events.length === 0 ? (
            <p className="text-[13.5px] text-muted">No recorded activity.</p>
          ) : (
            <ol className="flex flex-col">
              {q.data.events.map((e, i) => (
                <li key={i} className="flex gap-3 border-t border-line py-2.5 text-[13.5px] first:border-t-0 first:pt-0">
                  <span className="w-36 shrink-0 text-muted">{dateTime(e.at, true)}</span>
                  <span className="min-w-0">
                    <span className="font-semibold">{e.action}</span>
                    {e.by && <span className="text-muted"> · {e.by}</span>}
                    {e.details && <span className="block break-words text-muted">{e.details}</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Consent history" subtitle="Every consent change and opt-out, oldest kept." />
        <CardBody>
          {!q.data ? (
            <LoadingRows rows={2} cols={3} />
          ) : q.data.consents.length === 0 ? (
            <p className="text-[13.5px] text-muted">No consent records.</p>
          ) : (
            <SimpleTable
              head={['Date', 'Status', 'Source', 'Evidence or reason']}
              rows={q.data.consents.map((r) => [date(r.recordedAt), <StatusBadge key="s" status={r.status} />, r.source ?? '–', r.evidence ?? r.reason ?? '–'])}
            />
          )}
        </CardBody>
      </Card>
    </>
  );
}

function ClassificationCard({ customer: d }: { customer: CustomerDetail }) {
  const can = useCan();
  const qc = useQueryClient();
  const facets = useFacets();
  const [adding, setAdding] = useState(false);
  const [tag, setTag] = useState('');
  const editable = d.status === 'ACTIVE' && can(P.CUSTOMERS_TAGS);
  const refresh = () => qc.invalidateQueries({ queryKey: ['customers'] });
  const add = useMutation({
    mutationFn: () => api('/customers/tags', { body: { ids: [d.id], tag: tag.trim() } }),
    onSuccess: () => {
      toast.success(`Tag “${tag.trim()}” added`);
      setTag('');
      setAdding(false);
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (t: string) => api(`/customers/${d.id}/tags/${encodeURIComponent(t)}`, { method: 'DELETE' }),
    onSuccess: (_r, t) => {
      toast.success(`Tag “${t}” removed`);
      refresh();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const custom = d.customFieldDefinitions.filter((f) => f.key !== 'crop_type');
  const fmt = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v === null || v === undefined || v === '' ? null : String(v));
  return (
    <Card>
      <CardHeader title="Classification" />
      <CardBody>
        <p className="mb-2 text-[13.5px] text-muted">Tags</p>
        <div className="mb-4 flex flex-wrap items-center gap-1.5">
          {d.tags.map((t) => (
            <Chip key={t} onRemove={editable ? () => remove.mutate(t) : undefined}>
              {t}
            </Chip>
          ))}
          {d.highValue && !d.tags.some((t) => t.toLowerCase() === 'high value') && <Badge tone="orange">High value</Badge>}
          {editable &&
            (adding ? (
              <span className="flex items-center gap-1.5">
                <input
                  autoFocus
                  list="profile-tag-suggestions"
                  aria-label="New tag"
                  value={tag}
                  maxLength={60}
                  onChange={(e) => setTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && tag.trim()) add.mutate();
                    if (e.key === 'Escape') setAdding(false);
                  }}
                  className="h-7 w-32 rounded-md border border-line px-2 text-[13px] focus:border-ink focus:outline-none"
                />
                <datalist id="profile-tag-suggestions">
                  {(facets.data?.tags ?? []).filter((t) => !d.tags.includes(t)).map((t) => (
                    <option key={t} value={t} />
                  ))}
                </datalist>
                <Button size="sm" variant="primary" className="h-7" loading={add.isPending} disabled={!tag.trim()} onClick={() => add.mutate()}>
                  Add
                </Button>
              </span>
            ) : (
              <button type="button" onClick={() => setAdding(true)} className={cn('inline-flex h-6 items-center rounded-full border border-line bg-white px-2.5 text-[12px] font-medium hover:bg-canvas')}>
                + Add tag
              </button>
            ))}
          {!d.tags.length && !editable && <span className="text-[13.5px] text-muted">No tags</span>}
        </div>
        <DefinitionList
          rows={[
            ['Crop type', d.cropTypes.length ? d.cropTypes.join(', ') : '–'],
            ...custom.map(
              (f) =>
                [
                  f.label,
                  fmt(d.customFields?.[f.key]) ? (
                    <span key={f.key}>
                      {fmt(d.customFields?.[f.key])} <span className="text-muted">· custom field</span>
                    </span>
                  ) : (
                    '–'
                  ),
                ] as [string, React.ReactNode],
            ),
          ]}
        />
      </CardBody>
    </Card>
  );
}

/** Compact table used inside cards. A head entry can be [label, 'right'] to right-align a numeric column. */
function SimpleTable({ head, rows }: { head: (string | [string, 'right'])[]; rows: React.ReactNode[][] }) {
  const right = head.map((h) => Array.isArray(h) && h[1] === 'right');
  return (
    <div className="overflow-x-auto rounded-[10px] border border-line">
      <table className="w-full min-w-[520px] text-[13.5px]">
        <thead className="bg-[#fafaf8]">
          <tr className="border-b border-line">
            {head.map((h, i) => (
              <th key={i} className={cn('th h-9 px-3 text-left', right[i] && 'text-right')}>
                {Array.isArray(h) ? h[0] : h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line last:border-0">
              {r.map((cell, j) => (
                <td key={j} className={cn('px-3 py-2.5 align-top', right[j] && 'text-right tabular-nums')}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

