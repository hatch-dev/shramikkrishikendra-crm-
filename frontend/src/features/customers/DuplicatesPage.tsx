import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitMerge, RefreshCw } from 'lucide-react';
import { api, type Page } from '@/lib/api';
import { date, num, plural } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Banner, Button, Card, CardBody, CardHeader, ConfirmDialog, EmptyState, ErrorState, LoadingRows, PageHeader, Pagination, statusLabel, toast } from '@/components/ui';
import { FOUND_BY_LABELS } from './shared';

interface PairRow {
  id: string;
  a?: { id: string; code: string; fullName: string };
  b?: { id: string; code: string; fullName: string };
  matchedOn: string;
  foundBy: string;
  createdAt: string;
  skippedAt: string | null;
}

interface Side {
  id: string;
  code: string;
  status: string;
  fullName: string;
  mobile: string | null;
  mobileDisplay: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  pincode: string | null;
  source: string;
  consentStatus: string;
  consentAt: string | null;
  tags: string[];
  orders: number;
  notes: number;
  campaigns: number;
}

type MergeField = 'fullName' | 'mobile' | 'email' | 'address' | 'city' | 'district' | 'state' | 'pincode' | 'consent';

interface Compare {
  pair: { id: string; matchedOn: string; foundBy: string; status: string };
  main: Side;
  other: Side;
  defaults: Record<MergeField, string>;
  consentConflict: boolean;
}

/** Rows of the compare table. A row with `fields` is a choice; the choice applies to every listed merge field. */
const ROWS: { label: string; fields?: MergeField[]; show: (s: Side) => string }[] = [
  { label: 'Name', fields: ['fullName'], show: (s) => s.fullName },
  { label: 'Mobile', fields: ['mobile'], show: (s) => s.mobileDisplay ?? '–' },
  { label: 'Email', fields: ['email'], show: (s) => s.email ?? '–' },
  { label: 'Address', fields: ['address'], show: (s) => s.address ?? '–' },
  { label: 'City / village', fields: ['city'], show: (s) => s.city ?? '–' },
  { label: 'District / State', fields: ['district', 'state'], show: (s) => [s.district, s.state].filter(Boolean).join(', ') || '–' },
  { label: 'PIN code', fields: ['pincode'], show: (s) => s.pincode ?? '–' },
  { label: 'Source', show: (s) => s.source },
  { label: 'Consent', fields: ['consent'], show: (s) => consentText(s) },
  { label: 'Tags', show: (s) => (s.tags.length ? s.tags.join(', ') : '–') },
  { label: 'Orders', show: (s) => plural(s.orders, 'order') },
  { label: 'Notes', show: (s) => plural(s.notes, 'note') },
];

function consentText(s: Pick<Side, 'consentStatus' | 'consentAt'>) {
  return `${statusLabel(s.consentStatus)}${s.consentAt && s.consentStatus !== 'UNVERIFIED' ? ` · ${date(s.consentAt)}` : ''}`;
}

export function DuplicatesPage() {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const page = Math.max(1, Number(search.page) || 1);
  const pageSize = [10, 25, 50].includes(Number(search.pageSize)) ? Number(search.pageSize) : 25;
  const setSearch = (patch: Record<string, unknown>) => {
    const next = { ...search, ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === '') delete next[k];
    navigate({ to: '/customers/duplicates', search: next as never, replace: true });
  };

  const queue = useQuery({
    queryKey: ['customers', 'duplicates', page, pageSize],
    queryFn: () => api<Page<PairRow>>('/customers/duplicates', { query: { page, pageSize } }),
    placeholderData: keepPreviousData,
  });
  const items = queue.data?.items ?? [];
  const requested = typeof search.pair === 'string' ? search.pair : undefined;
  const pairId = requested && items.some((p) => p.id === requested) ? requested : items[0]?.id;

  const scan = useMutation({
    mutationFn: () => api<{ found: number }>('/customers/duplicates/scan', { body: {} }),
    onSuccess: (r) => {
      toast.success(r.found ? `Scan finished. ${plural(r.found, 'new pair')} to review.` : 'Scan finished. No new possible duplicates.');
      qc.invalidateQueries({ queryKey: ['customers'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const afterResolve = () => {
    setSearch({ pair: undefined });
    qc.invalidateQueries({ queryKey: ['customers'] });
  };

  return (
    <div>
      <PageHeader
        crumbs={[{ label: 'Customers', to: '/customers' }, { label: 'Possible duplicates' }]}
        title="Duplicate review"
        subtitle="Profiles that may belong to the same customer. Nothing is merged without a person confirming it."
        actions={
          <Button onClick={() => scan.mutate()} loading={scan.isPending} loadingText="Scanning…">
            <RefreshCw />
            Run scan now
          </Button>
        }
      />

      {queue.isError ? (
        <Card>
          <ErrorState error={queue.error} onRetry={() => queue.refetch()} />
        </Card>
      ) : queue.data && queue.data.total === 0 ? (
        <Card>
          <EmptyState title="No possible duplicates">New pairs appear here after imports, sync and the weekly scan.</EmptyState>
        </Card>
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          {pairId ? <ComparePanel key={pairId} pairId={pairId} onResolved={afterResolve} /> : <Card><LoadingRows rows={10} cols={3} /></Card>}

          <Card>
            <CardHeader title="Review queue" subtitle={<Link to="/settings" search={{ section: 'matching' } as never} className="hover:underline">Matching rules are set in Settings</Link>} />
            <CardBody>
              {!queue.data ? (
                <LoadingRows rows={5} cols={3} />
              ) : (
                <>
                  <div className="overflow-x-auto rounded-[10px] border border-line">
                    <table className="w-full min-w-[420px] text-[13.5px]">
                      <thead className="bg-[#fafaf8]">
                        <tr className="border-b border-line">
                          <th className="th h-9 px-3 text-left">Pair</th>
                          <th className="th px-3 text-left">Matched on</th>
                          <th className="th px-3 text-left">Found by</th>
                        </tr>
                      </thead>
                      <tbody>
                        {items.map((p) => (
                          <tr
                            key={p.id}
                            onClick={() => setSearch({ pair: p.id })}
                            aria-selected={p.id === pairId}
                            className={cn('cursor-pointer border-b border-line last:border-0 hover:bg-canvas/70', p.id === pairId && 'bg-brand-tint/60 hover:bg-brand-tint/60')}
                          >
                            <td className="px-3 py-2.5">
                              <button type="button" className="text-left font-semibold" onClick={(e) => (e.stopPropagation(), setSearch({ pair: p.id }))}>
                                {p.a?.fullName ?? '?'} ↔ {p.b?.fullName ?? '?'}
                              </button>
                              <span className="block text-[12.5px] text-muted">
                                {p.a?.code} · {p.b?.code}
                                {p.skippedAt ? ' · skipped' : ''}
                              </span>
                            </td>
                            <td className="px-3 py-2.5">{p.matchedOn}</td>
                            <td className="px-3 py-2.5">{FOUND_BY_LABELS[p.foundBy] ?? p.foundBy}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-3 text-[13px] text-muted">{plural(queue.data.total, 'pair')} to review</p>
                  {queue.data.total > pageSize && <Pagination page={page} pageSize={pageSize} total={queue.data.total} sizes={[10, 25, 50]} onPage={(p) => setSearch({ page: p === 1 ? undefined : p, pair: undefined })} onPageSize={(n) => setSearch({ pageSize: n === 25 ? undefined : n, page: undefined, pair: undefined })} />}
                </>
              )}
            </CardBody>
          </Card>
        </div>
      )}
    </div>
  );
}

function ComparePanel({ pairId, onResolved }: { pairId: string; onResolved: () => void }) {
  const q = useQuery({ queryKey: ['customers', 'duplicates', 'pair', pairId], queryFn: () => api<Compare>(`/customers/duplicates/${pairId}`) });
  const [mainId, setMainId] = useState<string | null>(null);
  const [choices, setChoices] = useState<Partial<Record<MergeField, string>>>({});
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (q.data) {
      setMainId(q.data.main.id);
      setChoices(q.data.defaults);
    }
  }, [q.data]);

  const dismiss = useMutation({
    mutationFn: () => api(`/customers/duplicates/${pairId}/dismiss`, { body: {} }),
    onSuccess: () => {
      toast.success('Marked as not a duplicate');
      onResolved();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const skip = useMutation({
    mutationFn: () => api(`/customers/duplicates/${pairId}/skip`, { body: {} }),
    onSuccess: () => {
      toast.info('Skipped for now. The pair moves to the end of the queue.');
      onResolved();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const d = q.data;
  const [left, right] = useMemo(() => {
    if (!d) return [null, null] as const;
    return mainId === d.other.id ? ([d.other, d.main] as const) : ([d.main, d.other] as const);
  }, [d, mainId]);

  if (q.isError) {
    return (
      <Card>
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </Card>
    );
  }
  if (!d || !left || !right) {
    return (
      <Card>
        <LoadingRows rows={10} cols={3} />
      </Card>
    );
  }

  const pick = (fields: MergeField[], id: string) => setChoices((c) => ({ ...c, ...Object.fromEntries(fields.map((f) => [f, id])) }));
  const chosen = (fields: MergeField[]) => choices[fields[0]!];
  const consentSide = choices.consent === right.id ? right : left;
  const tags = [...new Set([...left.tags, ...right.tags])];
  const strictLabel = statusLabel((d.defaults.consent === d.main.id ? d.main : d.other).consentStatus);
  const busy = dismiss.isPending || skip.isPending;

  const merge = async () => {
    try {
      const r = await api<{ survivorId: string; mergedCode: string; pairsLeft: number }>(`/customers/duplicates/${pairId}/merge`, { body: { survivorId: left.id, choices } });
      toast.success(`Profiles merged. ${r.pairsLeft === 0 ? 'No pairs' : plural(r.pairsLeft, 'pair')} left to review.`);
      onResolved();
    } catch (e) {
      toast.error(errorMessage(e));
      throw e;
    }
  };

  return (
    <Card>
      <CardHeader title="Compare and choose values" subtitle="Pick the value to keep for each field." />
      <CardBody>
        {d.consentConflict && (
          <Banner tone="warning" title="Check consent" className="mb-3">
            The two profiles disagree on consent. The stricter value ({strictLabel}) is selected by default.
          </Banner>
        )}
        <div className="overflow-x-auto rounded-[10px] border border-line">
          <table className="w-full min-w-[560px] text-[13.5px]">
            <thead className="bg-[#fafaf8]">
              <tr className="border-b border-line">
                <th className="th h-10 w-36 px-3 text-left">Field</th>
                <th className="th px-3 text-left">
                  <Link to="/customers/$customerId" params={{ customerId: left.id }} className="hover:underline">
                    {left.code}
                  </Link>{' '}
                  · keep as main
                </th>
                <th className="th px-3 text-left">
                  <Link to="/customers/$customerId" params={{ customerId: right.id }} className="hover:underline">
                    {right.code}
                  </Link>{' '}
                  <button type="button" onClick={() => setMainId(right.id)} className="ml-1 normal-case tracking-normal text-ink hover:underline">
                    Keep as main instead
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {ROWS.map((row) => (
                <tr key={row.label} className="border-b border-line">
                  <th scope="row" className="px-3 py-2.5 text-left font-semibold">
                    {row.label}
                  </th>
                  {[left, right].map((side) => (
                    <td key={side.id} className="px-3 py-2.5 align-top">
                      {row.fields ? (
                        <label className="flex cursor-pointer items-start gap-2">
                          <input type="radio" name={`${pairId}-${row.label}`} checked={chosen(row.fields) === side.id} onChange={() => pick(row.fields!, side.id)} className="mt-0.5 size-4 shrink-0 accent-[#007518]" />
                          <span className="break-words">{row.show(side)}</span>
                        </label>
                      ) : (
                        <span className="break-words">{row.show(side)}</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="bg-[#fafaf8]">
                <th scope="row" className="px-3 py-3 text-left font-semibold">
                  Result
                </th>
                <td colSpan={2} className="px-3 py-3 font-semibold">
                  One profile: {plural(left.orders + right.orders, 'order')}, {plural(left.notes + right.notes, 'note')}
                  {tags.length ? `, tags ${tags.join(', ')}` : ''}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-[13px] text-muted">Tags, orders, notes and campaign history are always combined. Matched on {d.pair.matchedOn.toLowerCase()}.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={() => dismiss.mutate()} loading={dismiss.isPending} disabled={busy}>
            Not a duplicate
          </Button>
          <Button variant="ghost" onClick={() => skip.mutate()} loading={skip.isPending} disabled={busy}>
            Skip for now
          </Button>
          <Button variant="primary" onClick={() => setConfirm(true)} disabled={busy}>
            <GitMerge />
            Merge into one profile
          </Button>
        </div>
      </CardBody>

      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        tone="primary"
        title="Merge 2 profiles?"
        description={
          <>
            Orders, notes, tags and campaign history from {right.code} move to{' '}
            <strong className="text-text">
              {left.code} {choices.fullName === right.id ? right.fullName : left.fullName}
            </strong>
            . {right.code} is closed as merged. This is recorded in the audit log and cannot be undone.
          </>
        }
        confirmLabel="Merge profiles"
        onConfirm={merge}
      >
        <Banner tone="info">
          Consent kept: {consentText(consentSide)} (from {consentSide.code}).
        </Banner>
        <p className="mt-2 text-helper text-muted">{num(right.orders)} orders and {num(right.notes)} notes will move.</p>
      </ConfirmDialog>
    </Card>
  );
}
