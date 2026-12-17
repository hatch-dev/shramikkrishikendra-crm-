import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CheckCircle2, Filter, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { MONTH_NAMES, num } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Badge, Banner, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, ErrorState, Input, LoadingRows, Menu, PageHeader, Select, StatusBadge, Tabs, toast } from '@/components/ui';
import { useProducts } from './rule-editor';
import { AssociationDialog, CalendarEntryDialog, type Association, type CalendarEntry } from './seasonal-dialogs';
import { TEMPLATE_KEY, type RulesJson, type TemplateHandoff } from './types';

interface SeasonalTemplate {
  key: string;
  title: string;
  description: string;
  available: boolean;
  missing: string[];
  rules: RulesJson | null;
  count: number | null;
  calendarEntryIds: string[];
  unapprovedEntries: { id: string; state: string; crop: string }[];
  days?: number;
  productA?: string;
  productB?: string;
}

export function SeasonalPage() {
  const navigate = useNavigate();
  const can = useCan();
  const canEdit = can(P.CALENDAR_EDIT);
  const canApprove = can(P.CALENDAR_APPROVE);
  const qc = useQueryClient();

  // Scroll to the templates section when linked from the builder (#templates).
  useEffect(() => {
    if (window.location.hash === '#templates') setTimeout(() => document.getElementById('templates')?.scrollIntoView({ behavior: 'smooth' }), 300);
  }, []);

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'Segments', to: '/segments' }, { label: 'Seasonal' }]}
        title="Seasonal segmentation"
        subtitle="State-wise crop calendars, promotional months and product-to-season links used to plan seasonal campaigns."
      />
      <Tabs
        className="mb-4"
        items={[
          { value: 'builder', label: 'Segment builder' },
          { value: 'seasonal', label: 'Seasonal calendar' },
          { value: 'saved', label: 'Saved segments' },
        ]}
        value="seasonal"
        onChange={(v) => (v === 'builder' ? navigate({ to: '/segments' }) : v === 'saved' ? navigate({ to: '/segments', hash: 'saved' }) : undefined)}
      />
      <Banner tone="warning" title="Client approval needed" className="mb-4">
        Crop calendars and product suitability must be approved by the client. Examples are illustrative, not agronomic recommendations.
      </Banner>
      <div className="flex flex-col gap-4">
        <CropCalendar canEdit={canEdit} canApprove={canApprove} onChanged={() => qc.invalidateQueries({ queryKey: ['seasonal'] })} />
        <Associations canEdit={canEdit} />
        <Templates />
      </div>
    </div>
  );
}

// ───────────────────────── Crop calendar ─────────────────────────

function MonthCell({ season, promo }: { season: boolean; promo: boolean }) {
  if (!season && !promo) return <span className="sr-only">–</span>;
  const label = season && promo ? 'Season window and promotional month' : season ? 'Sowing / season window' : 'Promotional month';
  return (
    <span
      title={label}
      aria-label={label}
      role="img"
      className={cn('mx-auto block h-3.5 w-6 rounded-[3px]', season && !promo && 'bg-green', promo && !season && 'bg-brand')}
      style={season && promo ? { background: 'repeating-linear-gradient(135deg, #007518 0 4px, #EE6A3A 4px 8px)' } : undefined}
    />
  );
}

function CropCalendar({ canEdit, canApprove, onChanged }: { canEdit: boolean; canApprove: boolean; onChanged: () => void }) {
  const [state, setState] = useState('');
  const [editing, setEditing] = useState<CalendarEntry | null>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<CalendarEntry | null>(null);
  const [deleteError, setDeleteError] = useState<string>();
  const all = useQuery({ queryKey: ['seasonal', 'calendar'], queryFn: () => api<CalendarEntry[]>('/seasonal/calendar') });
  const rows = (all.data ?? []).filter((e) => !state || e.state === state);
  const states = [...new Set((all.data ?? []).map((e) => e.state))].sort();

  const approve = useMutation({
    mutationFn: ({ id, ok }: { id: string; ok: boolean }) => api(`/seasonal/calendar/${id}/${ok ? 'approve' : 'unapprove'}`, { body: {} }),
    onSuccess: (_, v) => {
      toast.success(v.ok ? 'Marked approved by client' : 'Back to awaiting client approval');
      onChanged();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const openEntry = (e: CalendarEntry | null) => {
    setEditing(e);
    setOpen(true);
  };

  return (
    <Card>
      <CardHeader
        title="Crop calendar"
        subtitle="Months shown are placeholders. The client supplies and approves every calendar entry."
        action={
          canEdit ? (
            <Button variant="primary" size="sm" onClick={() => openEntry(null)}>
              <Plus />
              Add calendar entry
            </Button>
          ) : undefined
        }
      />
      <CardBody>
        <div className="mb-3 flex flex-wrap items-center gap-4 text-[12.5px]">
          <span className="flex items-center gap-1.5">
            <MonthCell season promo={false} /> Sowing / season window
          </span>
          <span className="flex items-center gap-1.5">
            <MonthCell season={false} promo /> Promotional month
          </span>
          <span className="flex items-center gap-1.5">
            <MonthCell season promo /> Both
          </span>
          <Select aria-label="Filter state" value={state} onChange={(e) => setState(e.target.value)} className="ml-auto w-44">
            <option value="">All states</option>
            {states.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </div>
        {all.isError ? (
          <ErrorState error={all.error} onRetry={() => all.refetch()} />
        ) : !all.data ? (
          <LoadingRows rows={5} cols={6} />
        ) : rows.length === 0 ? (
          <EmptyState title="No calendar entries yet" action={canEdit ? <Button onClick={() => openEntry(null)}>Add calendar entry</Button> : undefined}>
            Add the client’s state-wise crop windows and promotional months. Seasonal templates use them to build segments.
          </EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-[10px] border border-line">
            <table className="w-full min-w-[980px] text-[13px]">
              <thead className="bg-[#fafaf8]">
                <tr className="border-b border-line">
                  <th className="th h-9 px-3 text-left">State</th>
                  <th className="th px-3 text-left">Crop · season</th>
                  {MONTH_NAMES.map((m) => (
                    <th key={m} className="th w-10 px-1 text-center">
                      {m}
                    </th>
                  ))}
                  <th className="th px-3 text-left">Approval</th>
                  <th className="th w-12 px-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id} className="border-b border-line last:border-0">
                    <td className="px-3 py-2.5 font-semibold">{e.state}</td>
                    <td className="px-3 py-2.5">
                      {e.crop}
                      {e.season ? ` · ${e.season}` : ''}
                      {(e.linkedCategories.length > 0 || e.linkedProducts.length > 0) && <div className="text-[12px] text-muted">{[...e.linkedCategories, ...e.linkedProducts].map((x) => x.name).join(', ')}</div>}
                    </td>
                    {MONTH_NAMES.map((m, i) => (
                      <td key={m} className="px-1 py-2.5 text-center">
                        <MonthCell season={e.seasonMonths.includes(i + 1)} promo={e.promoMonths.includes(i + 1)} />
                      </td>
                    ))}
                    <td className="px-3 py-2.5">
                      <StatusBadge status={e.approvalStatus} label={e.approvalStatus === 'APPROVED' ? 'Approved by client' : 'Awaiting client approval'} />
                    </td>
                    <td className="px-2 py-2.5 text-right">
                      {(canEdit || canApprove) && (
                        <Menu
                          label={`Actions for ${e.state} ${e.crop}`}
                          items={[
                            { label: 'Edit', icon: <Pencil />, onSelect: () => openEntry(e), hidden: !canEdit },
                            { label: 'Mark approved by client', icon: <CheckCircle2 />, onSelect: () => approve.mutate({ id: e.id, ok: true }), hidden: !canApprove || e.approvalStatus === 'APPROVED' },
                            { label: 'Withdraw approval', icon: <Undo2 />, onSelect: () => approve.mutate({ id: e.id, ok: false }), hidden: !canApprove || e.approvalStatus !== 'APPROVED' },
                            { label: 'Delete', icon: <Trash2 />, danger: true, onSelect: () => (setDeleteError(undefined), setDeleting(e)), hidden: !canEdit },
                          ]}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardBody>
      <CalendarEntryDialog open={open} onOpenChange={setOpen} entry={editing} onEditExisting={(id) => openEntry(all.data?.find((x) => x.id === id) ?? null)} />
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(v) => !v && setDeleting(null)}
        title={`Delete ${deleting?.state ?? ''} ${deleting?.crop.toLowerCase() ?? ''} entry?`}
        description="The entry is removed from the crop calendar. Segments that use it must be changed first."
        confirmLabel="Delete entry"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`/seasonal/calendar/${deleting!.id}`, { method: 'DELETE' });
            toast.success('Calendar entry deleted');
            onChanged();
          } catch (e) {
            setDeleteError(errorMessage(e));
            throw e;
          }
        }}
      >
        {deleteError && <Banner tone="danger">{deleteError}</Banner>}
      </ConfirmDialog>
    </Card>
  );
}

// ───────────────────────── Associations ─────────────────────────

function Associations({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Association | null>(null);
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<Association | null>(null);
  const q = useQuery({ queryKey: ['seasonal', 'associations'], queryFn: () => api<Association[]>('/seasonal/associations') });
  return (
    <Card>
      <CardHeader
        title="Product-to-season associations"
        action={
          canEdit ? (
            <Button size="sm" onClick={() => (setEditing(null), setOpen(true))}>
              <Plus />
              Add association
            </Button>
          ) : undefined
        }
      />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <LoadingRows rows={4} cols={4} />
        ) : q.data.length === 0 ? (
          <EmptyState title="No associations yet">Link products or categories to seasons so seasonal templates know what to target.</EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-[10px] border border-line">
            <table className="w-full min-w-[720px] text-[13.5px]">
              <thead className="bg-[#fafaf8]">
                <tr className="border-b border-line">
                  <th className="th h-9 px-3 text-left">Product or category</th>
                  <th className="th px-3 text-left">Season</th>
                  <th className="th px-3 text-left">Purpose</th>
                  <th className="th px-3 text-left">States</th>
                  <th className="th w-24 px-2">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {q.data.map((a) => (
                  <tr key={a.id} className="border-b border-line last:border-0">
                    <td className="px-3 py-2.5">
                      <div className="font-semibold">{a.name}</div>
                      <div className="text-[12px] text-muted">{a.kind === 'Category' ? `Category · ${num(a.productCount ?? 0)} products` : 'Product'}</div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="flex flex-wrap gap-1">
                        {a.seasons.map((s) => (
                          <Badge key={s} tone="green" dot={false}>
                            {s}
                          </Badge>
                        ))}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">{a.purpose}</td>
                    <td className="px-3 py-2.5">{a.states.length ? a.states.join(', ') : 'All'}</td>
                    <td className="px-2 py-2.5 text-right">
                      {canEdit && (
                        <span className="inline-flex gap-1">
                          <Button variant="ghost" size="icon-sm" aria-label={`Edit ${a.name}`} onClick={() => (setEditing(a), setOpen(true))}>
                            <Pencil />
                          </Button>
                          <Button variant="ghost" size="icon-sm" aria-label={`Delete ${a.name}`} onClick={() => setDeleting(a)}>
                            <Trash2 />
                          </Button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardBody>
      <AssociationDialog open={open} onOpenChange={setOpen} association={editing} />
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(v) => !v && setDeleting(null)}
        title={`Delete the ${deleting?.name ?? ''} association?`}
        description="Seasonal templates stop using this product or category for its seasons."
        confirmLabel="Delete"
        tone="danger"
        onConfirm={async () => {
          try {
            await api(`/seasonal/associations/${deleting!.id}`, { method: 'DELETE' });
            toast.success('Association deleted');
            qc.invalidateQueries({ queryKey: ['seasonal'] });
          } catch (e) {
            toast.error(errorMessage(e));
            throw e;
          }
        }}
      />
    </Card>
  );
}

// ───────────────────────── Templates ─────────────────────────

function Templates() {
  const navigate = useNavigate();
  const products = useProducts();
  const [days, setDays] = useState('');
  const [productA, setProductA] = useState('');
  const [productB, setProductB] = useState('');
  const [debouncedDays, setDebouncedDays] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedDays(days), 500);
    return () => clearTimeout(t);
  }, [days]);
  const daysValid = debouncedDays === '' || (Number(debouncedDays) >= 1 && Number(debouncedDays) <= 3650);
  const q = useQuery({
    queryKey: ['seasonal', 'templates', daysValid ? debouncedDays : '', productA, productB],
    queryFn: () => api<SeasonalTemplate[]>('/seasonal/templates', { query: { reactivationDays: daysValid && debouncedDays ? debouncedDays : undefined, productA: productA && productB ? productA : undefined, productB: productA && productB ? productB : undefined } }),
    placeholderData: keepPreviousData,
  });

  const build = (t: SeasonalTemplate) => {
    if (!t.rules) return;
    const name =
      t.key === 'reactivation' ? `Reactivation: no order in ${t.days ?? debouncedDays} days` : t.key === 'cross_sell' && t.productA ? `Bought ${t.productA}, not ${t.productB}` : `${t.title} buyers`;
    const handoff: TemplateHandoff = {
      name,
      description: t.description,
      rules: t.rules,
      calendarEntryIds: t.calendarEntryIds,
      isSeasonal: ['rabi', 'kharif', 'cotton'].includes(t.key),
      unapprovedEntries: t.unapprovedEntries,
    };
    sessionStorage.setItem(TEMPLATE_KEY, JSON.stringify(handoff));
    navigate({ to: '/segments', search: { template: t.key } as never });
  };

  const productOptions = products.data?.items ?? [];
  return (
    <Card id="templates">
      <CardHeader title="Seasonal segment templates" subtitle="Starting points from the scope document. Each opens the segment builder pre-filled." />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <LoadingRows rows={3} cols={4} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {q.data.map((t) => (
              <div key={t.key} className="flex flex-col gap-2 rounded-[12px] border border-line p-3.5">
                <h4 className="text-[14px] font-semibold">{t.title}</h4>
                <p className="text-[12.5px] text-muted">{t.description}</p>
                {t.key === 'reactivation' && (
                  <label className="flex items-center gap-2 text-[12.5px]">
                    Inactive for
                    <Input type="number" min={1} max={3650} value={days} placeholder={String(t.days ?? '')} onChange={(e) => setDays(e.target.value)} className="h-8 w-20" aria-label="Days without an order" aria-invalid={!daysValid} />
                    days
                  </label>
                )}
                {t.key === 'cross_sell' && (
                  <div className="flex flex-col gap-1.5">
                    <Select aria-label="Product A (bought)" value={productA} onChange={(e) => setProductA(e.target.value)} className="h-8 text-[12.5px]">
                      <option value="">Product A (bought)…</option>
                      {productOptions.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                    <Select aria-label="Product B (not bought)" value={productB} onChange={(e) => setProductB(e.target.value)} className="h-8 text-[12.5px]">
                      <option value="">Product B (not bought)…</option>
                      {productOptions
                        .filter((p) => p.id !== productA)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                    </Select>
                  </div>
                )}
                <div className="mt-auto pt-1">
                  {t.available ? (
                    <p className={cn('text-[13px] font-semibold', q.isFetching && 'opacity-60')}>{t.count === null ? '–' : `${num(t.count)} matching now`}</p>
                  ) : (
                    <ul className="flex flex-col gap-1 text-[12.5px] text-warn-ink">
                      {t.missing.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  )}
                  {t.unapprovedEntries.length > 0 && <p className="mt-1 text-[12px] text-warn-ink">{t.unapprovedEntries.length} calendar entr{t.unapprovedEntries.length === 1 ? 'y' : 'ies'} awaiting client approval</p>}
                  <Button size="sm" className="mt-2 w-full" onClick={() => build(t)} disabledReason={t.available ? undefined : t.missing[0]}>
                    <Filter />
                    Build segment
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardBody>
    </Card>
  );
}
