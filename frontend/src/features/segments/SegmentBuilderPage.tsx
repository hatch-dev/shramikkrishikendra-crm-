import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { CalendarRange, ListPlus, Save, Send, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type Page } from '@/lib/api';
import { P, useCan } from '@/lib/auth';
import { ago, date, num } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingRows,
  Menu,
  PageHeader,
  Pagination,
  SidePanel,
  Skeleton,
  StatusBadge,
  Textarea,
  toast,
} from '@/components/ui';
import { NewListDialog } from '@/features/lists/NewListDialog';
import { BreakdownList } from './breakdown';
import { ConditionsEditor, ExtraLabelsContext, useFieldCatalogue } from './rule-editor';
import { emptyRules, fromJson, REASON_LABELS, TEMPLATE_KEY, toJson, type PreviewResult, type RuleCustomer, type Rules, type SegmentDetail, type SegmentRow, type TemplateHandoff } from './types';

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function SegmentBuilderPage() {
  const params = useParams({ strict: false }) as { segmentId?: string };
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  // Router may parse numeric-looking values as numbers: coerce everything to strings.
  const s = (k: string) => (rawSearch[k] === undefined || rawSearch[k] === null ? undefined : String(rawSearch[k]));
  const search = { template: s('template'), product: s('product'), productName: s('productName'), op: s('op') };
  const productOp = search.op === 'not_purchased' ? 'not_purchased' : 'purchased';
  const segmentId = params.segmentId;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const canEdit = can(P.SEGMENTS_EDIT);

  const catalogue = useFieldCatalogue();
  const segment = useQuery({ queryKey: ['segments', segmentId], queryFn: () => api<SegmentDetail>(`/segments/${segmentId}`), enabled: Boolean(segmentId) });

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rules, setRules] = useState<Rules>(() => emptyRules());
  const [calendarEntryIds, setCalendarEntryIds] = useState<string[]>([]);
  const [isSeasonal, setIsSeasonal] = useState(false);
  const [templateUnapproved, setTemplateUnapproved] = useState<{ id: string; state: string; crop: string }[]>([]);
  const [baseline, setBaseline] = useState('');
  const [nameError, setNameError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [showAll, setShowAll] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string>();
  const loadedFor = useRef<string | undefined>(undefined);

  const signature = (n: string, d: string, r: Rules) => JSON.stringify([n.trim(), d.trim(), toJson(r).json]);

  // Load a saved segment, a seasonal template hand-off, or start empty.
  useEffect(() => {
    const key = segmentId ?? `new:${search.template ?? ''}:${search.product ?? ''}:${productOp}`;
    if (loadedFor.current === key) return;
    if (segmentId) {
      if (!segment.data) return;
      const r = fromJson(segment.data.rules);
      setName(segment.data.name);
      setDescription(segment.data.description ?? '');
      setRules(r);
      setCalendarEntryIds(segment.data.calendarEntryIds);
      setIsSeasonal(segment.data.isSeasonal);
      setTemplateUnapproved([]);
      setBaseline(signature(segment.data.name, segment.data.description ?? '', r));
    } else {
      let t: TemplateHandoff | null = null;
      if (search.template) {
        try {
          t = JSON.parse(sessionStorage.getItem(TEMPLATE_KEY) ?? 'null') as TemplateHandoff | null;
        } catch {
          t = null;
        }
      }
      // Products page "Buyers / Non-buyers": prefill one product condition.
      const fromProduct = !t && search.product;
      const r = t
        ? fromJson(t.rules)
        : fromProduct
          ? fromJson({ combinator: 'or', groups: [{ combinator: 'and', conditions: [{ field: 'products.product', op: productOp, value: [search.product!] }] }] })
          : emptyRules();
      setName(t?.name ?? (fromProduct && search.productName ? `${productOp === 'purchased' ? 'Buyers' : 'Non-buyers'} of ${search.productName}` : ''));
      setDescription(t?.description ?? '');
      setRules(r);
      setCalendarEntryIds(t?.calendarEntryIds ?? []);
      setIsSeasonal(Boolean(t?.isSeasonal));
      setTemplateUnapproved(t?.unapprovedEntries ?? []);
      setBaseline(signature('', '', emptyRules()));
    }
    setFieldErrors({});
    setNameError(undefined);
    loadedFor.current = key;
  }, [segmentId, segment.data, search.template, search.product, search.productName, productOp]);

  const { json, index, conditionCount } = useMemo(() => toJson(rules), [rules]);
  const extraLabels = useMemo(() => (search.product && search.productName ? { [search.product]: search.productName } : {}), [search.product, search.productName]);
  const jsonKey = JSON.stringify(json);
  const debouncedKey = useDebounced(jsonKey, 450);
  const dirty = signature(name, description, rules) !== baseline;
  const saved = Boolean(segmentId) && !dirty;

  const preview = useQuery({
    queryKey: ['segments', 'preview', debouncedKey],
    queryFn: ({ signal }) => api<PreviewResult>('/segments/preview', { body: { rules: JSON.parse(debouncedKey) }, signal }),
    placeholderData: keepPreviousData,
    retry: false,
    enabled: Boolean(catalogue.data),
  });

  // Map INCOMPLETE_CONDITION (0-based group/condition of the rules we sent) to the editor row.
  const previewError = preview.error instanceof ApiError ? preview.error : null;
  const serverRowError = useMemo(() => {
    if (!previewError || previewError.code !== 'INCOMPLETE_CONDITION' || debouncedKey !== jsonKey) return {};
    const g = Number(previewError.data.group);
    const c = Number(previewError.data.condition);
    const key = index[g]?.conditions[c];
    return key ? { [key]: `${previewError.message.replace(/\.$/, '')} before the count can update.` } : {};
  }, [previewError, index, debouncedKey, jsonKey]);
  const rowErrors = { ...serverRowError, ...fieldErrors };

  // Clear "pick a field" errors as soon as the row gets a field.
  useEffect(() => {
    setFieldErrors((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const g of rules.groups) for (const c of g.conditions) if (c.field && next[c.key]) (delete next[c.key], (changed = true));
      return changed ? next : prev;
    });
  }, [rules]);

  const validate = () => {
    const errs: Record<string, string> = {};
    let n = 0;
    for (const g of rules.groups)
      for (const c of g.conditions) {
        n += 1;
        if (!c.field) errs[c.key] = `Condition ${n} needs a field. Choose one or remove the condition.`;
      }
    setFieldErrors(errs);
    const nameErr = name.trim() ? undefined : 'Enter a segment name';
    setNameError(nameErr);
    if (nameErr || Object.keys(errs).length) return false;
    if (Object.keys(serverRowError).length) {
      toast.error('Fix the highlighted condition first.');
      return false;
    }
    return true;
  };

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim() || null, rules: json, calendarEntryIds, isSeasonal };
      return segmentId ? api<SegmentDetail>(`/segments/${segmentId}`, { method: 'PUT', body }) : api<SegmentDetail>('/segments', { body });
    },
    onSuccess: (s) => {
      toast.success('Segment saved');
      qc.invalidateQueries({ queryKey: ['segments'] });
      qc.setQueryData(['segments', s.id], s);
      const r = fromJson(s.rules);
      setBaseline(signature(s.name, s.description ?? '', r));
      if (!segmentId) {
        sessionStorage.removeItem(TEMPLATE_KEY);
        loadedFor.current = s.id;
        navigate({ to: '/segments/$segmentId', params: { segmentId: s.id } });
      }
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'INCOMPLETE_CONDITION') {
        const key = index[Number(e.data.group)]?.conditions[Number(e.data.condition)];
        if (key) setFieldErrors((p) => ({ ...p, [key]: e.message }));
        toast.error(e.message);
      } else if (e instanceof ApiError && e.fieldError('name')) setNameError(e.fieldError('name'));
      else toast.error(errorMessage(e));
    },
  });

  const remove = async () => {
    setDeleteError(undefined);
    try {
      await api(`/segments/${segmentId}`, { method: 'DELETE' });
      toast.success('Segment deleted');
      qc.invalidateQueries({ queryKey: ['segments'] });
      setDeleteOpen(false);
      navigate({ to: '/segments' });
    } catch (e) {
      setDeleteError(errorMessage(e));
      throw e;
    }
  };

  const data = preview.data;
  const stale = preview.isFetching || debouncedKey !== jsonKey;
  const unapproved = segment.data?.unapprovedCalendarEntries?.length ? segment.data.unapprovedCalendarEntries : templateUnapproved;
  const title = segmentId ? (segment.data?.name ?? 'Segment') : 'New segment';
  const saveDisabledReason = !canEdit ? 'Your role cannot edit segments.' : undefined;

  if (segmentId && segment.isError) {
    return (
      <div>
        <PageHeader crumbs={[{ label: 'Segments', to: '/segments' }, { label: 'Segment' }]} title="Segment builder" />
        <Card>
          <ErrorState error={segment.error} onRetry={() => segment.refetch()} />
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'Segments', to: '/segments' }, { label: title }]}
        title="Segment builder"
        subtitle="Combine filters with AND / OR, check the live count, then save as a segment or a list."
        actions={
          <>
            <Button onClick={() => validate() && save.mutate()} loading={save.isPending} disabledReason={saveDisabledReason}>
              <Save />
              {segmentId ? 'Save changes' : 'Save segment'}
            </Button>
            <Button onClick={() => validate() && setListOpen(true)} disabledReason={can(P.LISTS_EDIT) ? undefined : 'Your role cannot create lists.'}>
              <ListPlus />
              Save as list
            </Button>
            {can(P.CAMPAIGNS_PREPARE) &&
              (saved ? (
                <Button variant="primary" asChild>
                  <Link to="/campaigns/new" search={{ segmentId } as never}>
                    <Send />
                    Create campaign
                  </Link>
                </Button>
              ) : (
                <Button variant="primary" disabledReason={segmentId ? 'Save your changes first: a campaign uses the saved segment.' : 'Save the segment first: a campaign uses a saved segment.'}>
                  <Send />
                  Create campaign
                </Button>
              ))}
            {segmentId && canEdit && <Menu items={[{ label: 'Delete segment', icon: <Trash2 />, danger: true, onSelect: () => (setDeleteError(undefined), setDeleteOpen(true)) }]} />}
          </>
        }
      />

      {unapproved.length > 0 && (
        <Banner tone="warning" title="Unapproved entry used in a campaign" className="mb-4">
          This segment uses a calendar entry that is awaiting client approval ({unapproved.map((e) => `${e.state} ${e.crop.toLowerCase()}`).join(', ')}). Campaigns from it cannot be submitted until it is approved.
        </Banner>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardBody className="grid gap-4 md:grid-cols-2">
              <Field label="Segment name" required error={nameError}>
                {(id) => <Input id={id} value={name} maxLength={200} onChange={(e) => (setName(e.target.value), setNameError(undefined))} placeholder="e.g. Punjab–Haryana wheat buyers, last 12 months" aria-invalid={Boolean(nameError)} disabled={!canEdit} />}
              </Field>
              <Field label="Description">
                {(id) => <Textarea id={id} rows={1} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} placeholder="What this audience is for" disabled={!canEdit} />}
              </Field>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Conditions" />
            <CardBody>
              {catalogue.isError ? (
                <ErrorState error={catalogue.error} onRetry={() => catalogue.refetch()} />
              ) : !catalogue.data || (segmentId && !segment.data) ? (
                <LoadingRows rows={4} cols={3} />
              ) : (
                <ExtraLabelsContext.Provider value={extraLabels}>
                  <ConditionsEditor rules={rules} onChange={setRules} catalogue={catalogue.data} errors={rowErrors} readOnly={!canEdit} />
                </ExtraLabelsContext.Provider>
              )}
              <div className="mt-3 border-t border-line pt-3">
                <Button variant="ghost" size="sm" asChild>
                  <Link to="/segments/seasonal" hash="templates">
                    <CalendarRange />
                    Start from a seasonal template
                  </Link>
                </Button>
              </div>
            </CardBody>
          </Card>

          <SavedSegments activeId={segmentId} />
        </div>

        <aside className="flex min-w-0 flex-col gap-4" aria-label="Live count and preview">
          <Card>
            <CardHeader title="Live count" />
            <CardBody className="pt-1" aria-live="polite">
              <div className="text-[12.5px] text-muted">Matching customers</div>
              {!data && preview.isPending ? (
                <Skeleton className="my-1 h-8 w-28" />
              ) : (
                <div className="kpi-value tabular-nums" style={{ opacity: stale ? 0.6 : 1 }}>
                  {data ? num(data.count) : '–'}
                </div>
              )}
              <div className="mb-2 text-[12.5px] text-muted">
                {stale ? 'Updating…' : data ? `Updated ${ago(data.updatedAt)}` : ''}
                {data && !stale && (
                  <>
                    {' · '}
                    <button type="button" className="link" onClick={() => preview.refetch()}>
                      Refresh
                    </button>
                  </>
                )}
              </div>
              {previewError && previewError.code === 'INCOMPLETE_CONDITION' ? (
                <Banner tone="warning" title="Incomplete condition">
                  {previewError.message.replace(/\.$/, '')} before the count can update.
                </Banner>
              ) : preview.isError ? (
                <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
              ) : data ? (
                <>
                  <BreakdownList breakdown={data.breakdown} dim={stale} />
                  <p className="mt-2 text-[12.5px] text-muted">Exclusions are applied again when a campaign is sent.</p>
                  {conditionCount === 0 && <p className="mt-1 text-[12.5px] text-muted">No conditions yet: the count covers every active customer.</p>}
                </>
              ) : null}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Preview" />
            <CardBody className="pt-1">
              {!data ? (
                <LoadingRows rows={5} cols={3} />
              ) : data.count === 0 ? (
                <EmptyState title="No customers match">Loosen a condition or switch a group to ANY (OR).</EmptyState>
              ) : (
                <>
                  <div className="overflow-x-auto rounded-[10px] border border-line">
                    <table className="w-full text-[13px]">
                      <thead className="bg-[#fafaf8]">
                        <tr className="border-b border-line">
                          <th className="th h-9 px-3 text-left">Customer</th>
                          <th className="th px-3 text-left">State</th>
                          <th className="th px-3 text-left">Last purchase</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.sample.map((c) => (
                          <tr key={c.id} className="border-b border-line last:border-0">
                            <td className="px-3 py-2">
                              <Link to="/customers/$customerId" params={{ customerId: c.id }} className="link font-semibold">
                                {c.fullName}
                              </Link>
                            </td>
                            <td className="px-3 py-2">{c.state ?? '–'}</td>
                            <td className="whitespace-nowrap px-3 py-2">{c.lastOrderAt ? date(c.lastOrderAt) : '–'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <button type="button" className="link mt-2 text-[13px]" onClick={() => setShowAll(true)}>
                    See all {num(data.count)}
                  </button>
                </>
              )}
            </CardBody>
          </Card>
        </aside>
      </div>

      <AllMatchesPanel open={showAll} onOpenChange={setShowAll} rulesKey={jsonKey} total={data?.count} />
      <NewListDialog open={listOpen} onOpenChange={setListOpen} title="Save as list" source={{ segmentId: saved ? segmentId : null, rules: json, count: data?.count, suggestedName: name.trim() }} />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete “${segment.data?.name ?? 'segment'}”?`}
        description="Deleting a segment never deletes customers. Lists and campaigns built from it must be changed first."
        confirmLabel="Delete segment"
        tone="danger"
        onConfirm={remove}
      >
        {deleteError && <Banner tone="danger">{deleteError}</Banner>}
      </ConfirmDialog>
    </div>
  );
}

/** "See all": every matching customer with campaign eligibility and the exclusion reason. */
function AllMatchesPanel({ open, onOpenChange, rulesKey, total }: { open: boolean; onOpenChange: (v: boolean) => void; rulesKey: string; total?: number }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  useEffect(() => setPage(1), [rulesKey]);
  const q = useQuery({
    queryKey: ['segments', 'preview-customers', rulesKey, page, pageSize],
    queryFn: () => api<Page<RuleCustomer>>('/segments/preview/customers', { body: { rules: JSON.parse(rulesKey), page, pageSize } }),
    enabled: open,
    placeholderData: keepPreviousData,
  });
  return (
    <SidePanel open={open} onOpenChange={onOpenChange} title={`Matching customers${total !== undefined ? ` (${num(total)})` : ''}`} width="max-w-3xl">
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <LoadingRows rows={8} cols={4} />
      ) : (
        <>
          <div className="overflow-x-auto rounded-[10px] border border-line">
            <table className="w-full min-w-[560px] text-[13px]">
              <thead className="bg-[#fafaf8]">
                <tr className="border-b border-line">
                  <th className="th h-9 px-3 text-left">Customer</th>
                  <th className="th px-3 text-left">Location</th>
                  <th className="th px-3 text-right">Orders</th>
                  <th className="th px-3 text-left">Campaign eligibility</th>
                  <th className="th px-3 text-left">Reason</th>
                </tr>
              </thead>
              <tbody>
                {q.data.items.map((c) => (
                  <tr key={c.id} className="border-b border-line last:border-0">
                    <td className="px-3 py-2">
                      <Link to="/customers/$customerId" params={{ customerId: c.id }} className="link font-semibold">
                        {c.fullName}
                      </Link>
                      <div className="text-[12px] text-muted">{c.mobileDisplay ?? 'No mobile'}</div>
                    </td>
                    <td className="px-3 py-2">{[c.district, c.state].filter(Boolean).join(', ') || '–'}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{num(c.orderCount)}</td>
                    <td className="px-3 py-2">
                      <StatusBadge status={c.eligible ? 'ELIGIBLE' : 'EXCLUDED'} />
                    </td>
                    <td className="px-3 py-2 text-muted">{c.eligible ? '–' : (REASON_LABELS[c.reason] ?? c.reason)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={pageSize} total={q.data.total} onPage={setPage} onPageSize={(n) => (setPageSize(n), setPage(1))} />
        </>
      )}
    </SidePanel>
  );
}

function SavedSegments({ activeId }: { activeId?: string }) {
  const q = useQuery({ queryKey: ['segments', 'list', ''], queryFn: () => api<SegmentRow[]>('/segments') });
  return (
    <Card id="saved">
      <CardHeader title="Saved segments" />
      <CardBody>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !q.data ? (
          <LoadingRows rows={3} cols={5} />
        ) : q.data.length === 0 ? (
          <EmptyState title="No saved segments yet">Build conditions above and save them to reuse as lists and campaign audiences.</EmptyState>
        ) : (
          <div className="overflow-x-auto rounded-[10px] border border-line">
            <table className="w-full min-w-[620px] text-[13.5px]">
              <thead className="bg-[#fafaf8]">
                <tr className="border-b border-line">
                  <th className="th h-9 px-3 text-left">Segment</th>
                  <th className="th px-3 text-left">Rules</th>
                  <th className="th px-3 text-right">Customers</th>
                  <th className="th px-3 text-left">Updated</th>
                  <th className="th px-3 text-left">Owner</th>
                </tr>
              </thead>
              <tbody>
                {q.data.map((s) => (
                  <tr key={s.id} className={s.id === activeId ? 'border-b border-line bg-brand-tint/40 last:border-0' : 'border-b border-line last:border-0'}>
                    <td className="px-3 py-2.5">
                      <Link to="/segments/$segmentId" params={{ segmentId: s.id }} className="link font-semibold" aria-current={s.id === activeId ? 'page' : undefined}>
                        {s.name}
                      </Link>
                      {s.isSeasonal && <div className="text-[12px] text-muted">Seasonal</div>}
                    </td>
                    <td className="px-3 py-2.5 text-muted">{s.description || s.summary}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{s.customers === null ? '–' : num(s.customers)}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">{date(s.updatedAt)}</td>
                    <td className="px-3 py-2.5">{s.owner ?? '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
